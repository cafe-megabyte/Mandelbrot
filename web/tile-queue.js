import {renderBands} from './view.js';

// Keep jobs bounded, and split expensive work only at exact pixel boundaries.
// A mirrored band's top half maps to the bottom half of its reflected band.
// Splitting a local-reference job repeats its reference setup. Workers report
// setup time separately; the queue then predicts a job as setup + pixels*cost
// and splits only while the job's pixel work is at least setupRatio times one
// setup, i.e. while the duplicated setup costs at most 1/setupRatio of it.
// Without setup reports (global references, cold-start hints) the old rule
// remains: split while the predicted time exceeds the target.
export function createTileQueue(width, height, view, {adaptive = true, targetMilliseconds = 12, compact = false, minPixels = 1,
  setupRatio = 4} = {}) {
  if (!Number.isFinite(minPixels)) throw new RangeError('minPixels must be finite');
  if (!(setupRatio >= 0)) throw new RangeError('setupRatio must be nonnegative');
  minPixels = Math.max(1, Math.ceil(minPixels));
  // Start at the established size so cheap deep regions retain the same
  // message/reference count. Subdivide only after observing expensive work.
  // The distance colouring renders a one-pixel apron around each job (see
  // apronRegion in colouring.js): jobs of at most 254 x 62 keep the region
  // within the core's tile, and splits stop at 8 rows, where the apron adds
  // at most about 30% of pixels.
  const apron = view.colouring === 'distance', tileWidth = apron ? 254 : 256, minHeight = apron ? 8 : 1;
  const plan = renderBands(height, view, apron ? 62 : 64);
  const jobs = [];
  for (const band of plan.bands) for (let x = 0; x < width; x += tileWidth)
    jobs.push({x, ...band, width: Math.min(tileWidth, width - x)});
  let cursor = 0, total = jobs.length, costPerPixel = 0, setupCost = 0;
  const split = [];
  return {
    computedRows: plan.computedRows, mirroredRows: plan.mirroredRows,
    get total() { return total; },
    get exhausted() { return cursor === jobs.length && !split.length; },
    observe(milliseconds, pixels, setupMilliseconds = 0) {
      if (!adaptive || !view.deep || !(milliseconds > 0) || !pixels) return;
      const setup = setupMilliseconds > 0 ? Math.min(setupMilliseconds, milliseconds) : 0;
      // Pixel cost rises at once and decays slowly; setup is a running mean.
      const sample = (milliseconds - setup) / pixels;
      costPerPixel = costPerPixel ? Math.max(sample, costPerPixel * 0.85) : sample;
      if (setup) setupCost = setupCost ? setupCost * 0.75 + setup * 0.25 : setup;
    },
    take() {
      let job = split.pop() || jobs[cursor++];
      if (!job) { cursor = jobs.length; return null; }
      while (adaptive && view.deep && costPerPixel * job.width * job.height + setupCost > targetMilliseconds &&
          costPerPixel * job.width * job.height >= setupRatio * setupCost) {
        // A compact footprint tightens the local-reference radius without
        // increasing its pixel budget. Keep both horizontal children >=32;
        // original narrow frame-edge tiles remain valid.
        const splitWidth = compact ? job.width >= 64 : job.width > 32;
        if (splitWidth && (job.height === 1 || (compact && job.width > job.height) || (apron && job.height < 2 * minHeight))) {
          const first = Math.ceil(job.width / 2);
          // Splitting duplicates reference setup. An optional area floor
          // amortizes that cost; both children must satisfy the floor.
          // Original narrow/short frame-edge jobs may already be smaller.
          if ((job.width - first) * job.height < minPixels) break;
          split.push({...job, x: job.x + first, width: job.width - first});
          job = {...job, width: first};
        } else if (job.height >= 2 * minHeight) {
          const first = Math.ceil(job.height / 2), remainder = job.height - first;
          if (job.width * remainder < minPixels) break;
          split.push({...job, y: job.y + first, height: remainder});
          job = {...job, height: first, mirrorY: job.mirrorY === null ? null : job.mirrorY + remainder};
        } else break;
        ++total;
      }
      return job;
    }
  };
}
