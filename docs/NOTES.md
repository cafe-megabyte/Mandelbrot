# Development notes

Updated 15 November 2026. Keep this file brief; generated reports belong in
`build/internal/`, not in `docs/`.

## Current state

- Production option mask: **28427** (3851 plus `DEEP_DOUBLE_PERTURB` 8192 and
  `DEEP_DD_PERTURB` 16384). The old f64/ReferenceContext experiment stays removed;
  the new double path is a separate, non-inlined function (see below).
- Adaptive navigation preview: WebGPU/WGSL when f32 coordinates suffice;
  bounded WASM fallback while navigating. CPU cancellation is cooperative, with
  a hard timeout; the original compiled module is shared. Final rendering has priority.
- Accurate tiles appear in batches (125–500 ms). A buffered display replaces
  the initial SVG-clip experiment, which caused repeatable browser regressions.
  Owned dirty tile bytes use a bounded 8 MiB pool; display canvases and the pool
  are released on completion. Accurate staging uses CPU-backed canvases;
  overflow reads only dirty regions. Cold local-reference frames begin with small final
  tiles to avoid long initial calls before WASM tier-up. Prepared global references
  keep normal batches: tiny startup tiles caused a small throughput regression.
  Views wholly within
  conservative interior disks keep normal tiles and defer display copies;
  every final pixel is still computed by the original WASM core. A stationary
  shallow selection starts once its exact observed raster is available,
  without another display-cycle delay; active gestures keep their hold.
- Zooming retains the latest visible partial tiles at their original resolution,
  above coarse previews, including when a preview times out or is black. Frozen
  staging stores and queued bytes are released; older backgrounds are compacted
  so only one accurate fallback remains. Browser regression: `partial-zoom.html`.
- Safari trackpad gestures cancel overlapping wheel events and settle after
  150 ms idle even without `gestureend`. A continued gesture retains its cumulative
  scale and observes its starting element even after preview replacement;
  completion outside the image or on window blur releases the final render.
  Regression checks: `navigation-check.js` and browser `zoom.html`.
- Numerical core: November 2026 optimization rounds, see
  `docs/optimization-findings.md` and `docs/optimization-findings-2.md`
  (status per item). An earlier exact-centre
  experiment stays reverted: it exposed broader coordinate/colour issues.
- Navigation end snaps the centre by at most 1/4 pixel onto the real axis'
  half-pixel grid when the axis is visible (`alignAxis`), so conjugate rows can
  be mirrored. URL/API selections are never snapped.
- Progress pill: actual completed physical pixels, including mirrored rows;
  500 ms delay; tabular figures and stable widths; centred bullet;
  English default (commas), German primary browser language (dots).

## Zoom video (15 Nov)

- Menu "Zoom video": MP4 from the start view (-0.75, zoom 0) to the current
  view. `video-plan.js` (geometry), `video-export.js` (dialog, own render
  workers, compositing, WebCodecs H.264), `mp4-muxer.js` (ftyp/moov/mdat,
  one chunk, JSON metadata as `©cmt`). Check: `tests/video-check.js`.
- Keyframes at levels j*delta (delta = zoom/ceil(zoom) <= 1), oversampled by
  2^delta, all centred on the target: frame j..j+1 = keyframe j scaled by
  <= 2^delta, keyframe j+1 drawn over its centre. Every frame pixel has at
  least one computed pixel behind it. 40 levels at 30 fps: 41 keyframes
  instead of ~1300 frames.
- The frame centre moves from the start centre to the target; the target's
  offset decays like 2^-z, so early keyframes get a margin (1+2|offset|).
- Every second keyframe (counted back from the last) skips its inner part,
  which keyframe j+1 always covers (tiles wholly inside are never sent):
  ~12% fewer pixels. Holes in every keyframe would nest without end.
- Exact pixel reuse between keyframes (j's pixels at j+1's grid points) is not
  used: the grids only align for odd sizes and it would need a pixel mask in
  the core, for at most a quarter of the pixels.
- Keyframes use the view's iteration mode on their own raster (standard/
  sampled per keyframe, manual fixed); shallow keyframes drop surplus bits.
- Memory: up to four keyframes as 1024 px canvases with an 8 px apron (overlap
  hides scaling seams). 1080p: ~3844 x 2164 per keyframe.
- Bitrate 0.3 bit/pixel; lower values showed blocks in smooth gradients.
- "Faster" calculation oversamples by 2^(delta/2) instead of 2^delta: half the
  pixels; late in each doubling the outer ring is enlarged by up to 1.41x.
- The encode loop yields through a MessageChannel, not setTimeout: hidden
  pages throttle timers to one per second (later one per minute).
- Measured (6 cores, 1080p, sharp): zoom 14 at 720p in 3 s; zoom 42 portrait
  1080p in 2:16 (43 keyframes, 1306 frames, 109 MB).
- Default 60 fps (30 Nov).
- Progress runs from fine to coarse: ring, keyframe count, video bar with the
  overall percentage. Ring (14 Dec): completed share of the current keyframe, shown once it
  will take 5 s or more at its pace so far (`slowKeyframe`). It displays the
  pixel count the renderer already reported every 100 ms; workers, tile queue and
  WASM are unchanged. `pixelsOutsideHole` counts edge tiles of a hole only
  outside it; before, the share reached 100% too early. The share is pixels, not
  time, and stays at 0% during the reference orbit.
- Large videos on iPhone (30 Nov): the whole H.264 stream used to sit in memory
  and `new File([header, ...chunks])` copied it again (WebKit's BlobBuilder
  joins buffers into one growing vector), so a ~1 GB video needed 2-3 GB at the
  end; iOS ends the WebContent process and Safari reloads the page (dialog
  "closes", nothing saved). Now samples go in 4 MB batches to a worker that
  writes them with a sync access handle to OPFS (`zoom-video/`); the File is
  [header, OPFS file]. Fallback: 4 MB Blobs. A Web Lock per file marks it in
  use; other files are removed at the next video and 3 s after page load.
- WebKit's share sheet (`navigator.share`) reads every file completely into
  memory, so above `SHARE_LIMIT` (500 MB) touch devices download the file
  (Files app) instead and the setup dialog warns. A page cannot read the
  device's memory limit (no `deviceMemory`/`performance.memory` in Safari);
  the size estimate is bitrate x duration (VideoToolbox keeps to it).

## Colourings (4 Dec)

Menu "Färbung"/"Colouring": `smooth` (default, the core's palette colouring),
`binary` (binary decomposition), `distance` (distance estimate) and `bw`
(black and white). URL `&color=binary|distance|bw`, nothing for `smooth`, so old links stay valid and are
generated unchanged. Metadata always records `coloring` (default included).

- The default WASM modules are byte-identical to builds before this feature
  (compared `.wasm` and `.s`). `engine-{scalar,simd}-raw.wasm` are built from the
  same sources with `-DMANDELBROT_RAW`: `ESCAPE`/`KEEP` (mandelbrot.c) and
  `CERTIFIED` (deep-zoom.c) store n in `output[]` and z_n as floats instead of a
  colour. The orbit loops are untouched; deep pixels pass the same colour
  certificate, so every stage does the same work. The app loads the raw module
  on first use. `tests/raw-check.js`: n and z_n give the default module's palette
  index for every pixel (shallow and deep to 2^-1600).
- `web/colouring.js` continues each orbit from z_n to |z| > 2^16 (= escape radius
  2^16), then: binary darkens cells with Im z_N < 0 (rays and equipotentials);
  distance uses d = 1/(ln2 |grad nu|) pixels from central differences of nu. The
  distance jobs are at most 254 x 62 and render a one-pixel apron (no tile seams);
  splits stop at 8 rows. Measured at zoom 2^-100: binary as fast as smooth,
  distance ~18% slower.
- `bw` (black and white, `&color=bw`): the default module's output, every
  non-black pixel made white in the worker (`blackWhite`); the set stays black.
  The palette contains no black, so the set is exactly the core's interior.
- Distance tiles (254 wide) cross the 1024-pixel display surfaces; `putPixels`
  (app.js) splits them by surface column. Before that fix frames wider than 1024
  pixels showed dark vertical bars (seen in Firefox on a wide window).
- Binary decomposition is antisymmetric under conjugation: no mirrored rows.
- The navigation preview follows the colouring. WebGPU: uniform `mode` (0
  smooth, unchanged; 1 binary; 2 distance from the derivative dz/dc, d = |z| ln|z|
  / (|dz/dc| spacing), the limit of the final render's finite differences; 3 bw).
  WASM fallback: binary/distance use the raw module (sent once per preview worker
  after the app loaded it; no deep preview before that) and `colourTile` over the
  whole preview, bw uses `blackWhite`. Checked in headless Chrome: GPU and WASM
  previews agree for all four modes.
- Not yet: in videos the distance is measured in keyframe pixels, so adjacent keyframes
  (2^delta apart) may differ slightly in brightness at their seam (unverified).

## Iteration limit modes (15 Nov)

Why sampling exists: the tip of the main cardioid (cusp at x=0.25) "disappeared"
when zooming out. Reported case:

- `#x=0.25000011&y=0&zoom=33.8` shows the cusp; `#x=0.25000011&y=0&zoom=33.7`
  is completely black.
- Reproduced with 2048 x 1536 physical pixels (1024 x 768 CSS pixels, DPR 2;
  height decides the scale): standard 9472 at 33.8, 9216 at 33.7.
- The centre escapes only at iteration 9470 (independent 60-digit decimal orbit;
  near the cusp roughly pi/sqrt(x-0.25)); the whole view (~2e-10 wide) needs
  about as many. 9472 is just enough, 9216 is not.
- The standard steps by 256 per `ceil(level)`, so this step lies between 33.7
  and 33.8 only for some rasters: 1765-1891 or 3529-3782 physical pixels wide
  (width decides) or 1471-1575 or 2941-3151 high (height decides). Other rasters
  switch at another zoom.
- Not a regression: the standard formula is unchanged since October; the
  November optimizations did not cause it.
- With `iter=sampled` the same view on the same raster renders with 35584: the
  latest probe escape is 28409, and the image then also shows boundary
  structures above and below the real axis (render about 4 s with cached
  probes, instead of 50 ms for the black standard frame).

- Standard (`standardIterations` in `view.js`) depends on zoom and raster only.
- Sampled (`iter=sampled`): `probePoints` takes 9 fixed pixel centres (1/6, 1/2,
  5/6 of each axis), skipping exactly real members in [-2, 1/4] and the cardioid /
  period-2 disk. Render workers run `deep_probe` (fixed point, certified error as
  in `deep_reference`, no stored orbit, +64 bits up to 8 times) up to 4x standard
  before any reference or tile. Limit = max(standard, roundup256(1.25 * latest
  escape)). Depends only on URL and raster; results are cached per view/raster.
  Cost: up to 9 orbits of 4x standard at the view's precision.
- Manual (`iter=N`, 16..10,000,000): fixed while navigating; reset (`R`) returns
  to standard. Deep views allocate about 93 bytes per iteration in every render
  worker, so very high manual limits can exhaust memory.
- Raising a limit never changes an escaped pixel: colour depends on n and |z|,
  not on the limit. References: cusp32's centre escapes at 34366 > 9216, so its
  sampled render will most likely differ from the standard reference.

## Numerical rules and known limitations

- Escape: first iteration with `|z|² > 4`; equality is bounded. `c=2` escapes on iteration 2.
- Exactly real grid points in (-2, 1/4) are black without a reference (odd
  heights through a real centre, or axis rows after `alignAxis`). Exactly real
  references in [-2, 1/4] stop once |dZ/dc|*spacing > 2^64: their chaotic real
  orbit otherwise needs ~1 bit per iteration (the "frontman" at odd heights
  hung at 99%; global axis views never finished their reference). Both issues
  predate the November optimizations; regressions in `deep-check.c`.
- Finite iteration budget does not prove membership. Preserve the full raster
  and budget; uncertainty requires higher precision, not silent black pixels.
- Baseline limitations still present: escape on the final iteration may be
  coloured incorrectly; some fallback coordinates are rounded.
- Byte equality with the baseline alone does not prove correctness.
  Use the independent interval oracle in `tests/numerical-oracle.js`;
  target matching escape status/iteration and at most one RGB level per channel.
- Exact cusp32 centre: bounded through 34365 iterations, first escape at 34366.
  A small derivative is not an interior proof.
- No unverified fast-math, relaxed SIMD, FMA or loosened BLA tolerances.
- Orbit tolerances may be loosened only together with the colour certificate
  (T1): every escape decision stays proved, and an escaped pixel's palette index
  must provably equal the index of its exact magnitude; otherwise the pixel goes
  to the next stage. The fixed-point stage (2^-48) still accepts uncertified.
  Pixels whose exact phase lies on an index boundary (e.g. escape with
  |z|^2 just above 4, phase 96n) can never be certified and always end there.

## November 2026 round 2 (15 Nov)

- T1: DD, double/Extended and DD perturbation stop at 2^-16|z| (was 2^-30,
  DD 2^-32); `certified_colour` checks the index. Escape decisions use a
  per-pixel spread instead of the fixed 1e-7 band (`escape_spread`); a fixed
  1e-3 band cost boundary-80/100 10-13% (perturb_margin in Extended
  arithmetic). Valid for tolerances up to 2^-14. Measured 2^-16/18/20/24: all
  byte-identical on the sample, 2^-16 fastest; the certificate rejects
  0.003-0.03% of escapes. Its per-escape cost is visible only where pixels are
  very cheap: preperiodic-40 +3% (0.296 -> 0.305 s).
- S1: workers time local-reference setup separately (`deep_set_reference_pause`,
  results unchanged); the tile queue splits only while a job's pixel work is
  >= 4x one setup (`setupRatio`). Removes the cusp38 split cascade.
- P7: `perturb_batch` runs event-free stretches with lane state in locals and a
  precomputed run length; a due BLA check that provably chooses nothing
  (`bla_radius0`) no longer leaves the vector loop. Bit-identical.
- P6 (FMA via relaxed SIMD): measured +5% only in DD-heavy views after T1/P7;
  not adopted (third WASM variant, no JSC check, no Safari benefit).
- Accepted regression: preperiodic-40 +3% from the per-escape certificate.
- 4K, 5 workers, median of 3 alternating runs: 192.8 s -> 86.9 s (2.22x);
  cusp38 5.9x, branch29 2.9x, stern-explosion 2.8x, seahorse-24 2.3x,
  elefant 1.9x, links-ring 1.8x, cusp32 1.6x, boundary-80 1.36x. Hashes equal
  in 19 of 25 views; the other six already vary between baseline runs
  (seahorse-18: 4618 pixels between two baseline runs). 300 random pixels per
  view (seahorse-18, stern-explosion, drei-kern-samen) match the interval
  oracle exactly in both; the one membership difference (seahorse-18
  2136,1284) is black in the oracle and the new build, coloured in the old.

## November 2026 deep-zoom pipeline (10 Nov)

- Per pixel: perturbation (doubles down to 2^-480, else Extended), then
  interleaved DD (106 bits, only from 2^-52 up), then DD perturbation with a
  per-pixel exponent, then the fixed-point orbit. Uncertain pixels of a tile are
  deferred and resolved per stage; the fixed pass is resumable after growth.
- Perturbation bound amplifies by 2|z| (not 2(|Z|+|delta|)), with explicit
  reference-sample, rebase and margin terms; proof at `perturb_pixel`.
  Double path rounds at 2^-50 (proof at `perturb_rounding`), Extended at 2^-48.
- Double perturbation and DD run 4 lanes in 2 f64x2 pairs; lanes are
  bit-identical to the scalar code. High event rates (orbits along |z|=2 near
  c=-2) switch a tile back to the scalar loop.
- `ext()` must stay always_inline: out of line it returns through memory and
  costs 10-20% in every Extended operation.
- Start precision `-e+160` bits (was `-2e+192`); certified bounds request more.
- Limb products: column-wise accumulation, short products from column
  `fraction-2` with an exact full-product retry, rounding flag via ctz.
- Payload tail: DD copy of the reference orbit (32 bytes per sample) and an
  outward bound on reference_error/|Z|. Local references build it only when a
  tile needs DD perturbation (repeated identical pass).
- Local-reference setup is dominated by the DD series prefix; it starts at
  512 tile pixels (`PRECISE_SERIES_MIN_PIXELS`), smaller tiles use the tight
  double series. Prefix products/sums run in f64x2 lanes, bit-identical.

## November 2026 byte-identical speedups (8 Nov)

- Shallow SIMD: eight pixels stream through four interleaved `f64x2` orbits
  (was two) with one `any_true` exit test; an escaped, limit or cycled lane is
  refilled with the next pixel. Cycle checks at 64-step boundaries. Each pixel
  first runs 4 identical scalar iterations (measured best of 1/4/8/16/32/64).
- Limbs: Karatsuba also for odd limb counts (products from 32 limbs) and for
  squares (from 48 limbs). Workspace is proved <=2n limbs up to 2^20 limbs.
- The precise-series replay stops once its DD prefix ends; the orbit is unchanged.
- Render workers: at most 16 (was 8), still one logical core fewer than reported.
- Rejected, bit-identical but slower: `DEEP_DD_CACHE` (+2 to +10% in every DD
  case despite fewer products; the interleaved DD kernel now always uses cached
  squares); Karatsuba squares at 32-47 limbs (+11% at 33).
- Rejected: divisionless colour formula (P4): at most 3% even as an upper bound.
- No Node? `build/internal/host-tools/js-runner` has no optimizing WASM tier
  (about 14x slower); measure in a browser instead.

## Performance lessons

- Confirmed regression in **any** reference case: stop and discuss with the user.
  Repeat noisy measurements in alternating A/B order; other gains do not compensate.
- Failed experiment, three full 4K A/B pairs; identical images, zero f64 iterations:

| Case | Pair 1 | Pair 2 | Pair 3 |
| --- | ---: | ---: | ---: |
| Boundary80 | +8.89% | +8.54% | +15.64% |
| Boundary100 | +9.18% | +8.50% | +15.59% |
| Boundary400 | +6.29% | +26.21% | +8.15% |

- Experiment overhead affected paths outside f64; exact cause was not isolated.
- Hard regions are dominated by pixel fallbacks, not global reference preparation.
  Tiny adaptive tiles can repeat expensive local references.
- Existing series, bounded BLA, SIMD products and reference reuse already help.
  Possible future work: shorter certified BLA blocks, valid DD seeds, reference
  scheduling. The old migration plan is cancelled; none of these is newly enabled.
- Do not copy Fraktaler code into this project without a license review.
- Full comparisons freeze WASM, workers, view conversion and scheduler together;
  kernel-only measurements are not browser latency. Budget: at most 16 MiB extra per worker.
- Progressive display temporarily adds up to four bytes per frame pixel
  (about 32 MiB at 4K, 127 MiB at 8K) plus the bounded tile pool, outside worker memory. Fast frames may
  finish before any display buffers are allocated. A canceled partial frame may
  retain one additional display raster during navigation, without its staging
  stores or tile pool. Benchmark GPU/compositor
  work with the target raster fully inside the browser viewport.

## Documentation policy

- README: use, build, deployment; keep short.
- `docs/`: brief text notes, compact references and the README preview.
- No source snapshots, WASM, extra screenshots, raw pixels, duplicate JSON or full logs.
- Historical raw artifacts and the superseded implementation plan were removed
  during this cleanup; reference coordinates and test tools remain under `tests/`.
