// "Zoom video": an MP4 of a zoom from the start view to the current view.
// Only a few keyframes are calculated (web/video-plan.js); WebCodecs encodes
// H.264 and web/mp4-muxer.js writes the file. Everything runs locally, in its
// own render workers, inside a modal dialog that leaves the current view alone.
import {createView, probeLimit, probePoints, sampledIterations, standardIterations} from './view.js';
import {createTileQueue} from './tile-queue.js';
import {createPngMetadata} from './png-metadata.js';
import {VIDEO_START, avcLevel, insideHole, pixelsOutsideHole, slowKeyframe, videoPlan} from './video-plan.js';
import {mp4Header} from './mp4-muxer.js';
import {usesRaw} from './colouring.js';

const SVG = 'http://www.w3.org/2000/svg';
const TILE_BYTES = 256 * 64 * 4, SURFACE_SIZE = 1024;
// Neighbouring surfaces overlap by up to APRON pixels when drawn, so scaled
// edges never let the black background through.
const APRON = 8;
// Unique worker URLs: WebKit merges concurrent loads of one URL and the merged
// loads bypass the service worker, so they fail offline (see app.js).
let videoWorkerSerial = 0;

export const RESOLUTIONS = [{name: '720p', width: 1280, height: 720}, {name: '1080p', width: 1920, height: 1080},
  {name: '1440p', width: 2560, height: 1440}, {name: '4K', width: 3840, height: 2160}];
export const SPEEDS = [{name: 'fast', seconds: 0.5}, {name: 'normal', seconds: 1}, {name: 'slow', seconds: 2}];
export const FRAME_RATES = [30, 60];
export const QUALITIES = [{name: 'high', value: 1}, {name: 'fast', value: 0.5}];

const COPY = {
  en: {
    title: 'Zoom video', intro: 'A zoom from the start view to the current view, as an MP4 video.',
    resolution: 'Resolution', speed: 'Speed', fps: 'Frame rate', fast: 'Fast', normal: 'Normal', slow: 'Slow',
    quality: 'Calculation', high: 'Sharp', quick: 'Faster',
    qualityHigh: 'Every video pixel is calculated at least once.', qualityFast: 'Half the pixels; edges are slightly softer at times.',
    speedHint: '{s} s per doubling of the zoom',
    summary: '{d} · {f} frames from {k} calculated keyframes of {w} × {h} pixels',
    unsupported: 'This browser cannot encode H.264 video at this size.', checking: 'Checking the video encoder…',
    create: 'Create video', cancel: 'Cancel', close: 'Close', save: 'Save video',
    running: 'Creating video…', keyframe: 'Keyframe {i} of {n}', probing: 'Keyframe {i} of {n} · sampling the iteration limit',
    reference: 'Keyframe {i} of {n} · reference orbit', frames: 'Video: {p}% · {f} of {t} frames · {e}',
    current: 'Current keyframe', percent: '{p}%',
    keepOpen: 'Keep this page open until the video is finished.',
    done: 'Video ready', doneDetail: '{w} × {h} · {d} · {b} · calculated in {e}',
    failed: "The video couldn't be created", memory: 'Not enough memory for this resolution. Try a smaller one.',
    size: 'about {b}', framesSize: 'Video: {p}% · {f} of {t} frames · {b} · {e}',
    large: 'About {b}: too large for a phone or tablet to save to Photos – the share sheet needs the whole video in memory, and when that runs out the page just reloads. It will be downloaded to the Files app instead. 30 fps, a lower resolution or a faster speed make it smaller.',
    noDisk: 'This browser cannot write the video to temporary storage, so it is kept in memory while it is created. On a phone or tablet the page may reload before it is finished.',
    downloadHint: 'Too large for the share sheet: the video is downloaded to the Files app (Downloads). From there it can be saved to Photos.',
    quota: 'Not enough free storage for the video.'
  },
  de: {
    title: 'Zoomfahrt als Video', intro: 'Eine Zoomfahrt vom Startbild bis zum aktuellen Ausschnitt, als MP4-Video.',
    resolution: 'Auflösung', speed: 'Tempo', fps: 'Bildrate', fast: 'Schnell', normal: 'Normal', slow: 'Langsam',
    quality: 'Berechnung', high: 'Scharf', quick: 'Schneller',
    qualityHigh: 'Jedes Videopixel wird mindestens einmal berechnet.', qualityFast: 'Halb so viele Pixel; Ränder zeitweise etwas weicher.',
    speedHint: '{s} s pro Verdopplung des Zooms',
    summary: '{d} · {f} Bilder aus {k} berechneten Schlüsselbildern mit {w} × {h} Pixeln',
    unsupported: 'Dieser Browser kann H.264-Video in dieser Größe nicht kodieren.', checking: 'Video-Encoder wird geprüft…',
    create: 'Video erstellen', cancel: 'Abbrechen', close: 'Schließen', save: 'Video speichern',
    running: 'Video wird erstellt…', keyframe: 'Schlüsselbild {i} von {n}', probing: 'Schlüsselbild {i} von {n} · Iterationsgrenze wird ermittelt',
    reference: 'Schlüsselbild {i} von {n} · Referenzorbit', frames: 'Video: {p} % · {f} von {t} Bildern · {e}',
    current: 'Aktuelles Schlüsselbild', percent: '{p} %',
    keepOpen: 'Diese Seite bitte geöffnet lassen, bis das Video fertig ist.',
    done: 'Video fertig', doneDetail: '{w} × {h} · {d} · {b} · berechnet in {e}',
    failed: 'Das Video konnte nicht erstellt werden', memory: 'Nicht genug Speicher für diese Auflösung. Bitte eine kleinere wählen.',
    size: 'ca. {b}', framesSize: 'Video: {p} % · {f} von {t} Bildern · {b} · {e}',
    large: 'Ca. {b} – zu groß, um es auf Smartphone oder Tablet in Fotos zu sichern: Das Teilen-Menü braucht das ganze Video im Arbeitsspeicher, und reicht der nicht, lädt die Seite einfach neu. Es wird deshalb in die Dateien-App geladen. Kleiner wird es mit 30 fps, geringerer Auflösung oder schnellerem Tempo.',
    noDisk: 'Dieser Browser kann das Video nicht in einen Zwischenspeicher schreiben, es bleibt beim Erstellen im Arbeitsspeicher. Auf Smartphone oder Tablet kann die Seite deshalb vorher neu laden.',
    downloadHint: 'Zu groß für das Teilen-Menü: Das Video wird in die Dateien-App geladen (Downloads). Von dort lässt es sich in Fotos sichern.',
    quota: 'Nicht genug freier Speicherplatz für das Video.'
  }
};

const STYLE = `
dialog.mandelbrot-video{padding:0;border:1px solid rgba(255,255,255,.18);border-radius:14px;background:#15171d;color:#f4f7ff;
  width:min(440px,calc(100vw - 32px));max-height:calc(100dvh - 32px);overflow:auto;box-sizing:border-box;
  font:400 15px/1.4 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;box-shadow:0 8px 40px rgba(0,0,0,.6);color-scheme:dark}
dialog.mandelbrot-video::backdrop{background:rgba(0,0,0,.45);touch-action:none}
dialog.mandelbrot-video,dialog.mandelbrot-video *{touch-action:pan-y;overscroll-behavior:contain}
.mandelbrot-video [hidden]{display:none!important}
.mandelbrot-video .mv-body{padding:18px}
.mandelbrot-video h2{margin:0 0 6px;font-size:17px;font-weight:600}
.mandelbrot-video p{margin:0}
.mandelbrot-video .mv-intro,.mandelbrot-video .mv-note{font-size:13px;color:rgba(244,247,255,.7)}
.mandelbrot-video .mv-label{margin:14px 0 6px;font-size:13px;color:rgba(244,247,255,.75)}
.mandelbrot-video .mv-segments{display:flex;border:1px solid rgba(255,255,255,.2);border-radius:8px;overflow:hidden}
.mandelbrot-video .mv-segments button{flex:1;min-width:0;min-height:40px;padding:0 6px;border:0;background:none;color:inherit;font:inherit;
  font-size:14px;cursor:pointer}
.mandelbrot-video .mv-segments button+button{border-left:1px solid rgba(255,255,255,.2)}
.mandelbrot-video .mv-segments button[aria-pressed=true]{background:#b4ffff;color:#05262a;font-weight:500}
.mandelbrot-video .mv-hint{margin-top:4px;font-size:12px;color:rgba(244,247,255,.6)}
.mandelbrot-video .mv-summary{margin-top:14px;font-size:13px;color:rgba(244,247,255,.85);font-variant-numeric:tabular-nums}
.mandelbrot-video .mv-error{margin-top:8px;font-size:13px;color:#ff9c9c}
.mandelbrot-video .mv-warning{margin-top:10px;padding:8px 10px;border-radius:8px;background:rgba(255,196,90,.12);
  border:1px solid rgba(255,196,90,.45);font-size:13px;color:#ffd890}
.mandelbrot-video .mv-status{margin-top:10px;font-size:13px;font-variant-numeric:tabular-nums}
.mandelbrot-video .mv-bar{height:6px;margin:10px 0;border-radius:3px;background:#3b414c;overflow:hidden}
.mandelbrot-video .mv-fill{height:100%;background:#b4ffff;transform-origin:left;transform:scaleX(0)}
.mandelbrot-video .mv-progress{text-align:center;text-wrap:balance}
.mandelbrot-video .mv-ring{position:relative;width:80px;height:80px;margin:16px auto 12px;font-size:17px;font-variant-numeric:tabular-nums}
.mandelbrot-video .mv-ring.mv-idle{visibility:hidden}
.mandelbrot-video .mv-ring svg{display:block;width:100%;height:100%;transform:rotate(-90deg)}
.mandelbrot-video .mv-ring circle{fill:none;stroke:#3b414c;stroke-width:4}
.mandelbrot-video .mv-ring circle+circle{stroke:#b4ffff;stroke-dasharray:100;stroke-dashoffset:100}
.mandelbrot-video .mv-ring span{position:absolute;inset:0;display:flex;align-items:center;justify-content:center}
.mandelbrot-video .mv-buttons{display:flex;gap:10px;justify-content:flex-end;margin-top:18px}
.mandelbrot-video .mv-buttons button{min-height:40px;padding:0 18px;border-radius:8px;border:1px solid rgba(255,255,255,.25);background:none;
  color:inherit;font:inherit;cursor:pointer}
.mandelbrot-video .mv-buttons button.mv-primary{background:#b4ffff;border-color:#b4ffff;color:#05262a;font-weight:500}
.mandelbrot-video .mv-buttons button:disabled{opacity:.45;cursor:default}
.mandelbrot-video :focus-visible{outline:2px solid #b4ffff;outline-offset:-2px}
@media (max-width:599px){
  dialog.mandelbrot-video{width:100%;max-width:100%;margin:auto 0 0;border-radius:14px 14px 0 0;border-width:1px 0 0;
    padding-bottom:env(safe-area-inset-bottom)}
}`;

export function videoSupported(windowRef = globalThis) {
  return typeof windowRef.VideoEncoder === 'function' && typeof windowRef.VideoFrame === 'function';
}

// H.264 configurations from the most to the least capable profile.
export function encoderConfigs(width, height, fps) {
  const level = avcLevel(width, height, fps).toString(16).padStart(2, '0');
  // Fractal detail and smooth gradients need about 0.3 bits per pixel.
  const bitrate = Math.round(width * height * fps * 0.3);
  return ['6400', '4d00', '4200'].map(profile => ({codec: `avc1.${profile}${level}`, width, height, bitrate,
    framerate: fps, bitrateMode: 'variable', latencyMode: 'quality', avc: {format: 'avc'}}));
}
async function supportedConfig(windowRef, width, height, fps) {
  for (const config of encoderConfigs(width, height, fps)) {
    for (const candidate of [config, {...config, bitrateMode: undefined}]) {
      try {
        const result = await windowRef.VideoEncoder.isConfigSupported(candidate);
        if (result.supported) return result.config || candidate;
      } catch {}
    }
  }
  return null;
}

// Keyframe views share the target centre, rounded to the precision their
// own zoom needs: the extra bits of a deep target would only slow them down.
export function keyframeView(target, keyframe) {
  const bits = Math.ceil(Math.max(160, keyframe.zoom + 160) / 32) * 32, shift = BigInt(target.bits - bits);
  let real = BigInt(target.real), imag = BigInt(target.imag);
  if (shift > 0n) { real >>= shift; imag >>= shift; } else { real <<= -shift; imag <<= -shift; }
  return createView({bits, real: real.toString(), imag: imag.toString(), zoom: keyframe.zoom, revision: 0,
    iterationMode: target.iterationMode, manualIterations: target.manualIterations, colouring: target.colouring})
    .snapshot(keyframe.width, keyframe.height, keyframe.width, keyframe.height);
}

// Renders keyframes one at a time with its own engine and reference workers,
// following the protocol of web/app.js (probes, global reference, tiles).
function createKeyframeRenderer(api) {
  const slots = [];
  let job = null, generation = 0, referenceWorker = null, referenceIterations = 0, warm = false, disposed = false;

  // Binary decomposition and distance need the raw WASM module (see app.js).
  let rawModule = null;
  async function startWorkers(colouring) {
    if (usesRaw(colouring)) rawModule = await api.rawModule();
    return Promise.all(Array.from({length: Math.max(1, api.workers || 1)}, () => new Promise((resolve, reject) => {
      const worker = new Worker(new URL(`./engine-worker.js?video=${++videoWorkerSerial}`, import.meta.url), {type: 'module'});
      const slot = {worker, ready: false, busy: false, task: null, buffer: new ArrayBuffer(TILE_BYTES)};
      slots.push(slot);
      worker.onmessage = ({data}) => {
        if (data.type === 'ready' && !slot.ready) { slot.ready = true; resolve(); dispatch(slot); return; }
        if (data.type === 'error' && !slot.ready) { reject(new Error(data.message)); return; }
        received(slot, data);
      };
      worker.onerror = event => { const error = new Error(event.message || 'Render worker failed');
        if (!slot.ready) reject(error); else fail(error); };
      worker.postMessage({type: 'init', module: api.module, rawModule: rawModule, engineOptions: api.engineOptions});
    })));
  }
  function fail(error) {
    if (disposed || !job) return;
    const current = job; job = null; current.reject(error);
  }
  function release(surfaces) { for (const surface of surfaces) surface.canvas.width = 0; surfaces.length = 0; }

  function render(keyframe, target, progress) {
    return new Promise((resolve, reject) => {
      const surfaces = [];
      try {
        const view = keyframeView(target, keyframe);
        for (let y0 = 0; y0 < keyframe.height; y0 += SURFACE_SIZE) for (let x0 = 0; x0 < keyframe.width; x0 += SURFACE_SIZE) {
          const left = Math.max(0, x0 - APRON), top = Math.max(0, y0 - APRON);
          const right = Math.min(keyframe.width, x0 + SURFACE_SIZE + APRON), bottom = Math.min(keyframe.height, y0 + SURFACE_SIZE + APRON);
          const hole = keyframe.hole;
          // Surfaces wholly inside the hole are never visible.
          if (hole && left >= hole.x0 && right <= hole.x1 && top >= hole.y0 && bottom <= hole.y1) continue;
          const canvas = api.document.createElement('canvas'); canvas.width = right - left; canvas.height = bottom - top;
          const context = canvas.getContext('2d', {alpha: false});
          if (!context) { canvas.width = 0; throw Object.assign(new Error('Canvas allocation failed'), {memory: true}); }
          surfaces.push({canvas, context, left, top, right, bottom, x0, y0,
            x1: Math.min(keyframe.width, x0 + SURFACE_SIZE), y1: Math.min(keyframe.height, y0 + SURFACE_SIZE)});
        }
        const policy = api.tilePolicy(view);
        const queue = createTileQueue(keyframe.width, keyframe.height, view, policy);
        // Fresh workers start cold: small first tiles let WASM tier up.
        if (view.deep && !view.perturb && !warm) queue.observe(12, Math.max(256, policy.minPixels || 1));
        const holeArea = keyframe.hole ? (keyframe.hole.x1 - keyframe.hole.x0) * (keyframe.hole.y1 - keyframe.hole.y0) : 0;
        const current = job = {generation: ++generation, keyframe, view, queue, surfaces, retry: [], active: 0, started: false,
          reference: null, probe: null, precisionHint: 0, pixels: 0, target: keyframe.width * keyframe.height - holeArea,
          mirror: new Uint8ClampedArray(TILE_BYTES), progress, lastProgress: 0};
        current.resolve = () => resolve({keyframe, view: current.view, surfaces});
        current.reject = error => { release(surfaces); reject(error); };
        if (view.iterationMode === 'sampled') {
          const minimumBits = Math.ceil((-view.exponent + 160) / 32) * 32, limit = probeLimit(view.standardIterations);
          const jobs = probePoints(view, keyframe.width, keyframe.height).map((point, index) =>
            ({type: 'probe', generation: job.generation, index, ...point, minimumBits, limit}));
          job.probe = {jobs: jobs.reverse(), count: jobs.length, escapes: []};
          progress({phase: 'probe'});
          if (!jobs.length) finishProbes(); else for (const slot of slots) dispatch(slot);
        } else begin();
      } catch (error) { job = null; release(surfaces); reject(error); }
    });
  }
  function finishProbes() {
    const result = sampledIterations(job.view.standardIterations, job.probe.escapes);
    job.probe = null; job.view = {...job.view, iterations: result.iterations};
    begin();
  }
  function begin() {
    const current = job;
    current.started = true;
    if (current.view.perturb) {
      if (referenceWorker && current.view.iterations * 2 < referenceIterations) { referenceWorker.terminate(); referenceWorker = null; }
      if (!referenceWorker) {
        referenceWorker = new Worker(new URL(`./reference-worker.js?video=${++videoWorkerSerial}`, import.meta.url), {type: 'module'});
        referenceWorker.postMessage({type: 'init', module: api.module, engineOptions: api.engineOptions});
        referenceIterations = 0;
      }
      referenceIterations = Math.max(referenceIterations, current.view.iterations);
      const worker = referenceWorker;
      worker.onmessage = ({data}) => {
        if (job !== current || data.generation !== current.generation) return;
        if (data.type === 'error') { fail(new Error(data.message)); return; }
        if (data.type !== 'reference') return;
        current.reference = data;
        for (const slot of slots) dispatch(slot);
      };
      worker.onerror = event => fail(new Error(event.message || 'Reference worker failed'));
      current.progress({phase: 'reference'});
      worker.postMessage({type: 'prepare', generation: current.generation, view: current.view,
        width: current.keyframe.width, height: current.keyframe.height});
    } else current.progress({phase: 'tiles', fraction: 0});
    for (const slot of slots) dispatch(slot);
    check();
  }
  function dispatch(slot) {
    if (disposed || !job || !slot.ready || slot.busy) return;
    if (job.probe) {
      const probe = job.probe.jobs.pop();
      if (!probe) return;
      slot.busy = true; slot.task = probe; slot.worker.postMessage(probe);
      return;
    }
    if (!job.started || (job.view.perturb && !job.reference)) return;
    let task = job.retry.pop();
    while (!task) {
      const tile = job.queue.take();
      if (!tile) return;
      if (!insideHole(job.keyframe.hole, tile)) task = {type: 'render', generation: job.generation, ...tile};
    }
    if (job.view.perturb && slot.referenceGeneration !== job.generation) {
      slot.worker.postMessage({type: 'reference', generation: job.generation, bits: job.reference.bits,
        view: job.view, buffer: job.reference.buffer});
      slot.referenceGeneration = job.generation;
    }
    if (slot.configuredGeneration !== job.generation) {
      slot.worker.postMessage({type: 'configure', generation: job.generation, view: job.view,
        frameWidth: job.keyframe.width, frameHeight: job.keyframe.height, precisionHint: job.precisionHint});
      slot.configuredGeneration = job.generation;
    }
    slot.busy = true; slot.task = task; ++job.active;
    const buffer = slot.buffer; slot.buffer = null;
    slot.worker.postMessage({...task, precisionHint: job.precisionHint, buffer}, buffer ? [buffer] : []);
  }
  function received(slot, data) {
    if (disposed) return;
    if (data.type === 'error') { fail(new Error(data.message)); return; }
    const task = slot.task;
    slot.busy = false; slot.task = null;
    if (data.type === 'probe') {
      slot.configuredGeneration = slot.referenceGeneration = undefined;
      if (job?.probe && data.generation === job.generation) {
        job.probe.escapes.push(data.escape);
        if (job.probe.escapes.length === job.probe.count) finishProbes();
      }
    } else if (data.type === 'tile') {
      slot.buffer = data.buffer;
      if (job && data.generation === job.generation) {
        --job.active;
        job.queue.observe(data.timing?.computeMilliseconds, data.width * data.height, data.timing?.setupMilliseconds);
        job.precisionHint = Math.max(job.precisionHint, data.precisionBits || 0);
        const pixels = new Uint8ClampedArray(data.buffer, 0, data.width * data.height * 4);
        put(job, data.x, data.y, data.width, data.height, pixels);
        job.pixels += pixelsOutsideHole(job.keyframe.hole, data.x, data.y, data.width, data.height);
        if (task.mirrorY !== null && task.mirrorY !== undefined) {
          const stride = data.width * 4, reflected = job.mirror.subarray(0, pixels.length);
          for (let row = 0; row < data.height; ++row)
            reflected.set(pixels.subarray(row * stride, (row + 1) * stride), (data.height - 1 - row) * stride);
          put(job, data.x, task.mirrorY, data.width, data.height, reflected);
          job.pixels += pixelsOutsideHole(job.keyframe.hole, data.x, task.mirrorY, data.width, data.height);
        }
        const now = performance.now();
        if (now - job.lastProgress > 100) { job.lastProgress = now; job.progress({phase: 'tiles', fraction: Math.min(1, job.pixels / job.target)}); }
      }
    }
    for (const other of slots) dispatch(other);
    check();
  }
  function check() {
    if (!job || !job.started || job.active || job.retry.length || !job.queue.exhausted) return;
    // A hole can leave the queue unexhausted until take() runs past it.
    const current = job; job = null;
    if (current.view.deep && !current.view.perturb) warm = true;
    current.resolve();
  }
  function put(current, x, y, width, height, pixels) {
    const image = new ImageData(pixels, width, height);
    for (const surface of current.surfaces) {
      const left = Math.max(x, surface.left), right = Math.min(x + width, surface.right);
      const top = Math.max(y, surface.top), bottom = Math.min(y + height, surface.bottom);
      if (left < right && top < bottom)
        surface.context.putImageData(image, x - surface.left, y - surface.top, left - x, top - y, right - left, bottom - top);
    }
  }
  function dispose() {
    const current = job;
    disposed = true; job = null; current?.reject(new Error('Cancelled'));
    for (const slot of slots) slot.worker.terminate();
    slots.length = 0; referenceWorker?.terminate(); referenceWorker = null;
  }
  return {start: startWorkers, render, release, dispose};
}

// Draws a keyframe's surfaces at its placement in the frame.
function drawKeyframe(context, rendered, place, width, height) {
  const extend = Math.min(APRON, Math.ceil(1.5 / place.scale));
  for (const surface of rendered.surfaces) {
    const sx0 = Math.max(surface.left, surface.x0 - extend), sx1 = Math.min(surface.right, surface.x1 + extend);
    const sy0 = Math.max(surface.top, surface.y0 - extend), sy1 = Math.min(surface.bottom, surface.y1 + extend);
    const dx = place.x + sx0 * place.scale, dy = place.y + sy0 * place.scale;
    const dw = (sx1 - sx0) * place.scale, dh = (sy1 - sy0) * place.scale;
    if (dx >= width || dy >= height || dx + dw <= 0 || dy + dh <= 0) continue;
    context.drawImage(surface.canvas, sx0 - surface.left, sy0 - surface.top, sx1 - sx0, sy1 - sy0, dx, dy, dw, dh);
  }
}

// Where the encoded samples go while a video is made. iOS ends (and Safari
// reloads) a page whose process outgrows its memory limit, and joining a
// long video held in memory into one File needed two to three times its size.
// So the samples are written to the origin-private file system when the
// browser allows it; the finished File then refers to that file on disk.
// Otherwise they are packed into Blobs as they arrive.
const STORE_DIRECTORY = 'zoom-video', STORE_LOCK = 'mandelbrot-zoom-video-', STORE_BATCH = 4 << 20, STORE_BACKLOG = 32 << 20;
const STORE_WORKER = `
let handle = null, at = 0, chain = Promise.resolve();
async function run(data) {
  if (data.type === 'open') {
    const root = await navigator.storage.getDirectory();
    const directory = await root.getDirectoryHandle(data.directory, {create: true});
    handle = await (await directory.getFileHandle(data.name, {create: true})).createSyncAccessHandle();
    await handle.truncate(0);
  } else if (data.type === 'write') {
    for (const part of data.parts) for (let offset = 0; offset < part.byteLength;) {
      let written = handle.write(part.subarray(offset), {at});
      if (written && typeof written.then === 'function') written = await written;
      if (!(written > 0)) throw new Error('Disk write failed');
      offset += written; at += written;
    }
  } else if (data.type === 'close') { await handle.flush(); await handle.close(); handle = null; }
}
onmessage = ({data}) => {
  chain = chain.then(() => run(data)).then(() => postMessage({id: data.id, size: at}),
    error => postMessage({id: data.id, error: String(error && error.message || error), quota: !!error && error.name === 'QuotaExceededError'}));
};`;

async function storeDirectory(windowRef, create) {
  const root = await windowRef.navigator.storage.getDirectory();
  return root.getDirectoryHandle(STORE_DIRECTORY, {create});
}
// Removes the files of earlier videos whose page no longer holds their lock
// (closed, reloaded or ended by the system).
export async function removeStaleVideos(windowRef, keep = null) {
  try {
    if (!windowRef.navigator?.storage?.getDirectory) return;
    const directory = await storeDirectory(windowRef, false);
    const held = new Set(((await windowRef.navigator.locks?.query?.())?.held || []).map(lock => lock.name));
    const names = [];
    for await (const name of directory.keys()) names.push(name);
    for (const name of names) if (name !== keep && !held.has(STORE_LOCK + name)) await directory.removeEntry(name).catch(() => {});
  } catch {}
}

function memoryStore() {
  const blobs = [];
  let batch = [], batchBytes = 0, size = 0;
  function pack() { if (batch.length) blobs.push(new Blob(batch)); batch = []; batchBytes = 0; }
  return {
    disk: false, error: null, get size() { return size; },
    async write(data) { batch.push(data); batchBytes += data.length; size += data.length; if (batchBytes >= STORE_BATCH) pack(); },
    async finish() { pack(); return new Blob(blobs); },
    discard() { blobs.length = 0; batch = []; }
  };
}

async function diskStore(windowRef) {
  const nav = windowRef.navigator;
  if (!nav?.storage?.getDirectory || typeof windowRef.Worker !== 'function') return null;
  const name = `video-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.h264`;
  let release = null, worker = null, workerUrl = null, serial = 0, batch = [], batchBytes = 0, size = 0, backlog = 0;
  const waiting = new Map(), drained = [];
  const store = {disk: true, error: null, get size() { return size; }};
  function request(message, transfer = []) {
    const id = ++serial;
    return new Promise((resolve, reject) => { waiting.set(id, {resolve, reject}); worker.postMessage({...message, id}, transfer); });
  }
  function discard() {
    worker?.terminate(); worker = null;
    if (workerUrl) URL.revokeObjectURL(workerUrl); workerUrl = null;
    for (const {reject} of waiting.values()) reject(new Error('Cancelled'));
    waiting.clear();
    storeDirectory(windowRef, false).then(directory => directory.removeEntry(name)).catch(() => {}).finally(() => { release?.(); release = null; });
  }
  try {
    // The lock tells other pages that this file is still in use.
    if (nav.locks?.request) await new Promise((resolve, reject) => {
      nav.locks.request(STORE_LOCK + name, () => { resolve(); return new Promise(done => { release = done; }); }).catch(reject);
    });
    await removeStaleVideos(windowRef, name);
    workerUrl = URL.createObjectURL(new Blob([STORE_WORKER], {type: 'text/javascript'}));
    worker = new Worker(workerUrl);
    worker.onmessage = ({data}) => {
      const entry = waiting.get(data.id);
      if (!entry) return;
      waiting.delete(data.id);
      if (data.error) entry.reject(Object.assign(new Error(data.error), {quota: data.quota}));
      else entry.resolve(data);
    };
    worker.onerror = event => { event.preventDefault?.(); store.error = new Error(event.message || 'Storage worker failed'); };
    await request({type: 'open', directory: STORE_DIRECTORY, name});
  } catch (error) { discard(); return null; }
  function flushBatch() {
    if (!batch.length) return;
    const parts = batch, bytes = batchBytes;
    batch = []; batchBytes = 0; backlog += bytes;
    request({type: 'write', parts}, parts.map(part => part.buffer)).then(() => {
      backlog -= bytes;
      while (drained.length && backlog < STORE_BACKLOG) drained.shift()();
    }, error => { store.error ||= error; while (drained.length) drained.shift()(); });
  }
  return Object.assign(store, {
    async write(data) {
      if (store.error) throw store.error;
      batch.push(data); batchBytes += data.length; size += data.length;
      if (batchBytes >= STORE_BATCH) flushBatch();
      // A slow disk must not pile the video up in memory after all.
      while (backlog >= STORE_BACKLOG && !store.error) await new Promise(resolve => drained.push(resolve));
      if (store.error) throw store.error;
    },
    async finish() {
      flushBatch();
      const closed = await request({type: 'close'});
      if (store.error) throw store.error;
      worker.terminate(); worker = null; URL.revokeObjectURL(workerUrl); workerUrl = null;
      const file = await (await (await storeDirectory(windowRef, false)).getFileHandle(name)).getFile();
      if (closed.size !== size || file.size !== size) throw new Error('The video file on disk is incomplete');
      return file;
    },
    discard
  });
}

export async function createSampleStore(windowRef) {
  return await diskStore(windowRef).catch(() => null) || memoryStore();
}

// Expected file size: the encoder keeps close to the requested bit rate
// (VideoToolbox) or stays below it.
export function estimatedVideoBytes(plan, config) {
  const bitrate = config?.bitrate || encoderConfigs(plan.width, plan.height, plan.fps)[0].bitrate;
  return Math.round(bitrate * plan.duration / 8);
}
// Phones and tablets: the share sheet (Save to Photos) reads the whole video
// into memory in WebKit, so above this size the video is downloaded instead
// (Files app). The device's memory limit cannot be read by a web page.
export const SHARE_LIMIT = 500 * 1048576;

export function createVideoExport(api) {
  const documentRef = api.document || document, windowRef = api.window || window;
  const text = COPY[api.language] || COPY.en, locale = api.language === 'de' ? 'de-DE' : 'en-US';
  const number = new Intl.NumberFormat(locale);
  const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key]);
  let style, dialog, elements = {}, buttons = {}, settings = {resolution: '1080p', speed: 'normal', fps: 60, quality: 'high'};
  let run = null, result = null, target = null, checkToken = 0, disposed = false;
  // Files of videos from pages that were closed or ended by the system.
  const cleanup = windowRef.setTimeout?.(() => removeStaleVideos(windowRef), 3000);
  // Phones and tablets: the share sheet, and a tighter memory limit.
  const handheld = () => !!windowRef.matchMedia?.('(pointer: coarse)').matches;

  function clock(seconds) {
    seconds = Math.max(0, Math.round(seconds));
    const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function duration(seconds) {
    return seconds < 60 ? `${new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(seconds)} s` : clock(seconds);
  }
  function megabytes(bytes) {
    // Fixed decimals (also "12,0 MB"), so the live counter keeps its width and does not flicker.
    const gigabytes = bytes >= 1073741824, places = gigabytes ? 2 : 1;
    const digits = new Intl.NumberFormat(locale, {minimumFractionDigits: places, maximumFractionDigits: places});
    return gigabytes ? `${digits.format(bytes / 1073741824)} GB` : `${digits.format(bytes / 1048576)} MB`;
  }

  function element(tag, className, parent, content) {
    const node = documentRef.createElement(tag);
    if (className) node.className = className;
    if (content !== undefined) node.textContent = content;
    parent?.append(node); return node;
  }
  function segments(parent, name, label, options) {
    element('p', 'mv-label', parent, label).id = `mandelbrot-video-${name}`;
    const group = element('div', 'mv-segments', parent);
    group.setAttribute('role', 'group'); group.setAttribute('aria-labelledby', `mandelbrot-video-${name}`);
    buttons[name] = options.map(([value, caption]) => {
      const button = element('button', '', group, caption); button.type = 'button'; button._value = value;
      button.addEventListener('click', () => { settings[name] = value; refresh(); });
      return button;
    });
  }
  function build() {
    style = element('style', '', documentRef.head, STYLE);
    dialog = element('dialog', 'mandelbrot-video', documentRef.body);
    dialog.setAttribute('lang', api.language); dialog.setAttribute('aria-labelledby', 'mandelbrot-video-title');
    const body = element('div', 'mv-body', dialog);
    elements.title = element('h2', '', body, text.title); elements.title.id = 'mandelbrot-video-title';
    elements.setup = element('div', '', body);
    element('p', 'mv-intro', elements.setup, text.intro);
    segments(elements.setup, 'resolution', text.resolution, RESOLUTIONS.map(entry => [entry.name, entry.name]));
    segments(elements.setup, 'speed', text.speed, SPEEDS.map(entry => [entry.name, text[entry.name]]));
    elements.speedHint = element('p', 'mv-hint', elements.setup);
    segments(elements.setup, 'fps', text.fps, FRAME_RATES.map(fps => [fps, `${fps} fps`]));
    segments(elements.setup, 'quality', text.quality, QUALITIES.map(entry => [entry.name, text[entry.name === 'fast' ? 'quick' : entry.name]]));
    elements.qualityHint = element('p', 'mv-hint', elements.setup);
    elements.summary = element('p', 'mv-summary', elements.setup);
    elements.warning = element('p', 'mv-warning', elements.setup);
    elements.support = element('p', 'mv-error', elements.setup);
    // From fine to coarse: the current keyframe (ring, only for slow ones), the
    // keyframes, the whole video.
    elements.progress = element('div', 'mv-progress', body);
    const ring = elements.ring = element('div', 'mv-ring', elements.progress);
    ring.setAttribute('role', 'progressbar'); ring.setAttribute('aria-label', text.current);
    ring.setAttribute('aria-valuemin', '0'); ring.setAttribute('aria-valuemax', '100');
    const svg = documentRef.createElementNS(SVG, 'svg'); svg.setAttribute('viewBox', '0 0 48 48'); svg.setAttribute('aria-hidden', 'true');
    for (let index = 0; index < 2; ++index) {
      const circle = elements.arc = documentRef.createElementNS(SVG, 'circle');
      for (const [name, value] of [['cx', 24], ['cy', 24], ['r', 21], ['pathLength', 100]]) circle.setAttribute(name, value);
      svg.append(circle);
    }
    ring.append(svg); elements.percent = element('span', '', ring);
    elements.keyframes = element('p', 'mv-status', elements.progress);
    const bar = element('div', 'mv-bar', elements.progress);
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
    elements.bar = bar; elements.fill = element('div', 'mv-fill', bar);
    elements.frames = element('p', 'mv-status', elements.progress);
    element('p', 'mv-note', elements.progress, text.keepOpen);
    elements.done = element('p', 'mv-summary', body);
    elements.doneHint = element('p', 'mv-note', body);
    elements.error = element('p', 'mv-error', body);
    const row = element('div', 'mv-buttons', body);
    buttons.cancel = element('button', '', row, text.cancel); buttons.cancel.type = 'button';
    buttons.cancel.addEventListener('click', () => { if (run) stop(); else close(); });
    buttons.create = element('button', 'mv-primary', row, text.create); buttons.create.type = 'button';
    buttons.create.addEventListener('click', create);
    buttons.save = element('button', 'mv-primary', row, text.save); buttons.save.type = 'button';
    buttons.save.addEventListener('click', save);
    // Escape must not throw away a long calculation; only the button cancels.
    dialog.addEventListener('cancel', event => { if (run) event.preventDefault(); });
    dialog.addEventListener('close', () => { if (run) stop(); });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend'])
      dialog.addEventListener(type, event => event.preventDefault(), {passive: false});
  }
  function videoSize() {
    const entry = RESOLUTIONS.find(item => item.name === settings.resolution) || RESOLUTIONS[1];
    // The video follows the window's orientation.
    const screen = api.screen?.(), portrait = screen && screen.height > screen.width;
    return portrait ? {width: entry.height, height: entry.width} : {width: entry.width, height: entry.height};
  }
  function plan() {
    const {width, height} = videoSize();
    const base = Math.max(3 / width, 2.5 / height);
    const offset = {x: (target.centreReal - VIDEO_START.real) / (width * base), y: (target.centreImag - VIDEO_START.imag) / (height * base)};
    const speed = SPEEDS.find(item => item.name === settings.speed) || SPEEDS[1];
    const quality = QUALITIES.find(item => item.name === settings.quality) || QUALITIES[0];
    return videoPlan({width, height, zoom: target.zoom, offset, secondsPerLevel: speed.seconds, fps: settings.fps, quality: quality.value});
  }
  function show(state) {
    elements.setup.hidden = state !== 'setup'; elements.progress.hidden = state !== 'running';
    elements.done.hidden = elements.doneHint.hidden = state !== 'done'; elements.error.hidden = state !== 'failed';
    buttons.create.hidden = state !== 'setup'; buttons.save.hidden = state !== 'done';
    buttons.cancel.textContent = state === 'setup' || state === 'running' ? text.cancel : text.close;
    elements.title.textContent = state === 'running' ? text.running : state === 'done' ? text.done
      : state === 'failed' ? text.failed : text.title;
  }
  function refresh() {
    for (const name of ['resolution', 'speed', 'fps', 'quality'])
      for (const button of buttons[name]) button.setAttribute('aria-pressed', String(button._value === settings[name]));
    const speed = SPEEDS.find(item => item.name === settings.speed);
    elements.speedHint.textContent = fill(text.speedHint, {s: new Intl.NumberFormat(locale).format(speed.seconds)});
    elements.qualityHint.textContent = settings.quality === 'fast' ? text.qualityFast : text.qualityHigh;
    const current = plan(), last = current.keyframes.at(-1);
    const summary = fill(text.summary, {d: duration(current.duration), f: number.format(current.frameCount),
      k: number.format(current.keyframes.length), w: number.format(last.width), h: number.format(last.height)});
    function estimate(config) {
      const bytes = estimatedVideoBytes(current, config);
      elements.summary.textContent = `${summary} · ${fill(text.size, {b: megabytes(bytes)})}`;
      elements.warning.textContent = handheld() && bytes > SHARE_LIMIT ? fill(text.large, {b: megabytes(bytes)}) : '';
      elements.warning.hidden = !elements.warning.textContent;
    }
    estimate(null);
    const token = ++checkToken;
    buttons.create.disabled = true; elements.support.textContent = '';
    supportedConfig(windowRef, current.width, current.height, current.fps).then(config => {
      if (token !== checkToken || disposed) return;
      buttons.create.disabled = !config; buttons.create._config = config;
      elements.support.textContent = config ? '' : text.unsupported;
      if (config) estimate(config);
    });
  }
  function open() {
    if (disposed || dialog?.open || !(api.target()?.zoom > 0)) return;
    if (!dialog) build();
    if (!run) {
      target = api.target();
      discardResult();
      show('setup'); refresh();
    }
    dialog.showModal();
    (run ? buttons.cancel : buttons.create.disabled ? buttons.cancel : buttons.create).focus();
  }
  function close() { if (dialog?.open) dialog.close(); }
  function discardResult() {
    if (!result) return;
    URL.revokeObjectURL?.(result.url); result.store?.discard(); result = null;
  }

  // Unchanged text leaves the page alone.
  function write(node, value) { if (node.textContent !== value) node.textContent = value; }
  // Progress of the keyframe being calculated. This only displays what the
  // renderer reports anyway (at most every 100 ms); the ring changes once per
  // percent. Once shown, the ring keeps its space, so the dialog does not jump.
  function keyframeProgress(index, fraction, finished) {
    const now = performance.now(), ring = run.ring;
    if (index !== undefined) {
      if (finished) {
        // Quick keyframes hide the ring again; the next slow one brings it back.
        if (ring.started !== null && now - ring.started < 3000) ring.visible = false;
        ring.started = null; ring.fraction = index === run.weights.length ? 1 : 0;
      } else {
        ring.started ??= now; ring.fraction = fraction || 0;
      }
    }
    if (!ring.visible && ring.started !== null) ring.visible = slowKeyframe(now - ring.started, ring.fraction);
    if (ring.visible) elements.ring.hidden = false;
    elements.ring.classList.toggle('mv-idle', !ring.visible);
    const percent = Math.floor(100 * ring.fraction);
    if (!ring.visible || percent === ring.percent) return;
    ring.percent = percent;
    elements.arc.style.strokeDashoffset = String(100 - percent);
    elements.percent.textContent = fill(text.percent, {p: percent});
    elements.ring.setAttribute('aria-valuenow', String(percent));
  }
  function status({keyframe, keyframes, phase, fraction, frames, frameCount, finished}) {
    if (!run) return;
    if (frames === undefined) keyframeProgress(keyframe, fraction, finished);
    if (keyframe !== undefined) {
      // Deep keyframes cost far more than shallow ones: weight each by its
      // computed pixels times its standard iteration limit.
      const weights = run.weights, done = weights.slice(0, keyframe).reduce((sum, value) => sum + value, 0);
      const part = Math.min(1, (done + (phase === 'tiles' ? (fraction || 0) * (weights[keyframe] || 0) : 0)) / run.totalWeight);
      run.keyframes = {i: Math.min(keyframe + 1, keyframes), n: keyframes, phase, part: Math.max(run.keyframes?.part || 0, part)};
    }
    if (frames !== undefined) run.frames = {frames, frameCount, bytes: run.store?.size || 0};
    // One percentage for the whole video: keyframes are nearly all of the
    // work, encoding the frames the small rest. It never moves backwards.
    let overall = 0;
    if (run.keyframes) {
      overall = Math.min(1, 0.95 * run.keyframes.part + 0.05 * (run.frames ? run.frames.frames / run.frames.frameCount : 0));
      const {i, n, phase: current} = run.keyframes;
      write(elements.keyframes, fill(current === 'probe' ? text.probing : current === 'reference' ? text.reference : text.keyframe,
        {i: number.format(i), n: number.format(n)}));
      elements.fill.style.transform = `scaleX(${overall})`;
      elements.bar.setAttribute('aria-valuenow', String(Math.floor(100 * overall)));
    }
    if (run.frames) write(elements.frames, fill(run.frames.bytes ? text.framesSize : text.frames, {p: Math.floor(100 * overall), f: number.format(run.frames.frames),
      t: number.format(run.frames.frameCount), b: megabytes(run.frames.bytes), e: clock((performance.now() - run.started) / 1000)}));
  }

  async function create() {
    const config = buttons.create._config;
    if (run || !config) return;
    const current = plan();
    const weights = current.keyframes.map(keyframe => {
      const hole = keyframe.hole ? (keyframe.hole.x1 - keyframe.hole.x0) * (keyframe.hole.y1 - keyframe.hole.y0) : 0;
      return (keyframe.width * keyframe.height - hole) * standardIterations(keyframe.zoom, keyframe.width, keyframe.height);
    });
    run = {cancelled: false, started: performance.now(), renderer: null, encoder: null, store: null, frames: null, wakeLock: null,
      ring: {started: null, fraction: 0, visible: false, percent: -1},
      weights, totalWeight: weights.reduce((sum, value) => sum + value, 0)};
    const job = run;
    elements.ring.hidden = true;
    show('running'); buttons.cancel.focus();
    status({keyframe: 0, keyframes: current.keyframes.length, phase: 'tiles', fraction: 0, frames: 0, frameCount: current.frameCount});
    const ticker = windowRef.setInterval(() => { if (run === job) status({}); }, 1000);
    try { job.wakeLock = await api.navigator?.wakeLock?.request('screen'); } catch {}
    try {
      const output = await encode(job, current, config);
      if (job.cancelled) return;
      result = output; job.store = null;
      elements.done.textContent = fill(text.doneDetail, {w: number.format(current.width), h: number.format(current.height),
        d: duration(current.duration), b: megabytes(output.file.size), e: clock((performance.now() - job.started) / 1000)});
      elements.doneHint.textContent = handheld() && output.file.size > SHARE_LIMIT ? text.downloadHint
        : handheld() && !output.store.disk && output.file.size > SHARE_LIMIT / 2 ? text.noDisk : '';
      show('done'); buttons.save.focus();
    } catch (error) {
      if (job.cancelled) return;
      console.error('Mandelbrot video:', error);
      elements.error.textContent = error?.quota ? text.quota
        : error?.memory || /memory|allocation/i.test(error?.message || '') ? text.memory : String(error?.message || error);
      show('failed');
    } finally {
      job.store?.discard();
      windowRef.clearInterval(ticker);
      job.renderer?.dispose(); try { if (job.encoder?.state !== 'closed') job.encoder?.close(); } catch {}
      job.wakeLock?.release?.().catch?.(() => {});
      if (run === job) run = null;
    }
  }
  function stop() {
    if (!run) return;
    const job = run; run = null; job.cancelled = true;
    job.renderer?.dispose(); try { job.encoder?.close(); } catch {}
    job.store?.discard(); job.store = null;
    if (dialog?.open) { show('setup'); refresh(); }
  }

  async function encode(job, current, config) {
    const renderer = job.renderer = createKeyframeRenderer({...api, document: documentRef});
    await renderer.start(target.colouring);
    const rendered = [], pending = [];
    let chain = Promise.resolve();
    // Keyframes are calculated in order, one ahead of the frames being encoded.
    function keyframe(index) {
      if (!pending[index]) pending[index] = chain = chain.then(() => {
        if (job.cancelled) throw new Error('Cancelled');
        return renderer.render(current.keyframes[index], target, detail =>
          status({keyframe: index, keyframes: current.keyframes.length, ...detail}));
      }).then(value => {
        rendered[index] = value;
        if (index === current.keyframes.length - 1) job.finalIterations = value.view.iterations;
        status({keyframe: index + 1, keyframes: current.keyframes.length, phase: 'tiles', fraction: 0, finished: true});
        return value;
      });
      return pending[index];
    }
    const store = job.store = await createSampleStore(windowRef);
    if (job.cancelled) throw new Error('Cancelled');
    // Only the sample sizes and times stay here; the bytes go to the store.
    const samples = [];
    let description = null, encoderError = null, writes = Promise.resolve();
    const encoder = job.encoder = new windowRef.VideoEncoder({
      output: (chunk, metadata) => {
        if (metadata?.decoderConfig?.description) {
          const source = metadata.decoderConfig.description;
          description = source instanceof ArrayBuffer ? new Uint8Array(source.slice(0))
            : new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength));
        }
        const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data);
        samples.push({size: data.length, timestamp: chunk.timestamp, key: chunk.type === 'key'});
        writes = writes.then(() => store.write(data)).catch(error => { encoderError ||= error; });
      },
      error: error => { encoderError = error; }
    });
    encoder.configure(config);
    const canvas = documentRef.createElement('canvas'); canvas.width = current.width; canvas.height = current.height;
    const context = canvas.getContext('2d', {alpha: false});
    if (!context) throw Object.assign(new Error('Canvas allocation failed'), {memory: true});
    context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
    const frameMicroseconds = 1e6 / current.fps;
    // Hidden pages throttle timers to one per second or minute; a message
    // round trip yields to worker messages without that delay.
    const channel = new MessageChannel(), yields = [];
    channel.port1.onmessage = () => yields.shift()?.();
    const yieldTask = () => new Promise(resolve => { yields.push(resolve); channel.port2.postMessage(null); });
    const dequeued = () => new Promise(resolve => {
      const timer = windowRef.setTimeout(done, 50);
      function done() { windowRef.clearTimeout(timer); encoder.removeEventListener?.('dequeue', done); resolve(); }
      encoder.addEventListener?.('dequeue', done);
    });
    try {
      for (let frame = 0; frame < current.frameCount; ++frame) {
        if (job.cancelled) throw new Error('Cancelled');
        if (encoderError) throw encoderError;
        const z = current.zoomAt(frame), interval = current.interval(z), used = current.drawKeyframes(interval);
        const layers = await Promise.all(used.map(keyframe));
        if (used.at(-1) + 1 < current.keyframes.length) keyframe(used.at(-1) + 1).catch(() => {});
        for (let index = 0; index < interval; ++index) if (rendered[index]) { renderer.release(rendered[index].surfaces); rendered[index] = null; }
        if (job.cancelled) throw new Error('Cancelled');
        context.fillStyle = '#000'; context.fillRect(0, 0, current.width, current.height);
        for (const layer of layers) drawKeyframe(context, layer, current.placement(layer.keyframe, z), current.width, current.height);
        const videoFrame = new windowRef.VideoFrame(canvas, {timestamp: Math.round(frame * frameMicroseconds),
          duration: Math.round(frameMicroseconds), alpha: 'discard'});
        encoder.encode(videoFrame, {keyFrame: frame % (2 * current.fps) === 0});
        videoFrame.close();
        status({frames: frame + 1, frameCount: current.frameCount});
        // Keep the encoder queue short; this also lets worker messages through.
        await yieldTask();
        while (encoder.encodeQueueSize > 3 && !job.cancelled && !encoderError) await dequeued();
        // ...and the storage backlog.
        await writes;
      }
      await encoder.flush();
      await writes;
    } finally {
      channel.port1.close(); canvas.width = 0;
      for (const layer of rendered) if (layer) renderer.release(layer.surfaces);
    }
    if (encoderError) throw encoderError;
    if (!description) throw new Error('The encoder returned no H.264 configuration');
    encoder.close();
    // The same JSON as in exported PNGs, for the last frame on the video
    // raster (its limit is the last keyframe's), plus the video's own fields.
    const last = createView({bits: target.bits, real: target.real, imag: target.imag, zoom: target.zoom, revision: 0,
      iterationMode: target.iterationMode, manualIterations: target.manualIterations, colouring: target.colouring})
      .snapshot(current.width, current.height, current.width, current.height);
    const metadata = createPngMetadata({view: {...last, iterations: job.finalIterations ?? last.iterations},
      width: current.width, height: current.height});
    delete metadata.icc_profile; delete metadata.color_space;
    Object.assign(metadata, {video_start_x: String(VIDEO_START.real), video_start_y: String(VIDEO_START.imag),
      video_start_zoom: '0', video_fps: current.fps, video_frames: current.frameCount, video_keyframes: current.keyframes.length});
    const header = mp4Header({width: current.width, height: current.height, fps: current.fps, avcC: description,
      samples, title: 'Mandelbrot', comment: JSON.stringify(metadata)});
    const name = `mandelbrot-zoom-${current.width}x${current.height}.mp4`;
    // A File of a Blob refers to its bytes; nothing large is copied here.
    const file = new File([header, await store.finish()], name, {type: 'video/mp4'});
    return {file, store, url: URL.createObjectURL(file)};
  }

  async function save() {
    if (!result) return;
    const {file} = result, nav = api.navigator;
    // Phones and tablets save videos to their library through the share sheet,
    // unless the video is too large for it (see SHARE_LIMIT).
    if (handheld() && file.size <= SHARE_LIMIT && nav?.canShare?.({files: [file]})) {
      try { await nav.share({files: [file]}); return; }
      catch (error) { if (error?.name === 'AbortError') return; }
    }
    const link = documentRef.createElement('a');
    link.href = result.url; link.download = file.name; link.hidden = true;
    documentRef.body.append(link); link.click(); link.remove();
  }

  return {
    open, close, isOpen: () => !!dialog?.open, busy: () => !!run,
    available: () => videoSupported(windowRef),
    dispose() {
      if (disposed) return;
      stop(); close(); disposed = true; windowRef.clearTimeout?.(cleanup);
      discardResult();
      dialog?.remove(); style?.remove(); dialog = style = null; result = null;
    }
  };
}
