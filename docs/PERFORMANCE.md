# Performance notes

What has been measured, what was built from it, and what didn't work. Read this before
another performance pass. Follow-up ideas are in [ROADMAP.md](ROADMAP.md#performance).

Unless stated otherwise, numbers come from 2026-11-03, on an Intel i9-10885H laptop
(8 cores / 16 threads), with the golden Sony A7 III raw. "Native" means
`cargo run --release`; "browser" means `npm run test:perf -w @rawtisserie/web`
(Chromium, 1920×1080 viewport, full preview 1344×896, draft 835×557).

## Where the time goes

- **Point operations are linear in pixel count**: about 75 ns per pixel, native and
  single-threaded. Exposure → calibration → saturation → shadows/highlights →
  primaries → filmic → sRGB (measured before colour balance replaced saturation and
  shadows/highlights). A full 2400×1600 render with the spatial stages cached
  takes 290 ms, a 1200×800 draft 71 ms. That's why a fixed 0.5 MP draft was used for
  every drag, and why drafts look blurry.
- **Colour primaries' table**: 64³ nodes, `clut` + `delta` ≈ 6 MB. A full build from
  cached weights is 12–17 ms native. Half of that was decoding the same 64 grid values
  over and over (now decoded once). A hue drag reaches ~38 % of the nodes, and ~96 % of
  those really change, so the incremental update (`ColorPrimariesStage::update`, about
  9 ms) is close to the floor without approximating `finish()`'s sin/cos. The weights
  (`FieldWeights`, ~70 ms) only rebuild for gamut coverage and smoothing.
- **The main thread during a drag** is mostly React and Chakra re-rendering on every
  pointer move (`useResolvedProps`, `cva`, emotion's `serializeStyles`), plus the
  browser's style recalc, hit testing, layout and paint. This floor is ~30 %
  `mainBusy` for any slider; image frames add comparatively little.

## Built

- **Worker pool for the point pass** (`apps/web/src/develop/pointPool.ts`,
  `point.worker.ts`). The workers share no memory: each runs its own copy of the wasm
  module and keeps a horizontal strip of the cached spatial image. So it needs no
  nightly Rust, no COOP/COEP headers, and no separate Node build. Colour/tone drags
  render at full size; spatial drags keep the draft.

  | browser, image fps | draft (before) | pool, 4 workers |
  | ------------------ | -------------- | --------------- |
  | exposure           | 835×557 @ 18   | 1344×896 @ 22   |
  | filmic contrast    | 835×557 @ 14   | 1344×896 @ 17   |
  | primaries hue      | 835×557 @ 10   | 1344×896 @ 11   |

- **Frames as `ImageBitmap`**: the pipeline worker builds the bitmap and the canvas
  takes it with `transferFromImageBitmap`. The main thread doesn't copy pixels
  (`putImageData` used to cost ~60 ms per 4 s drag in `Canvas2DResourceProvider`).
- **`ModulePanel` and `RenameDialog` memoised**, with stable handlers. A closed Chakra
  `Dialog` was re-rendering its state machine on every slider move (~35 ms per 4 s).
- **WebAssembly SIMD** (`+simd128` in `.cargo/config.toml`): the compiler vectorises the
  pipeline's loops. Same results (no float reassociation), and every stage is faster:
  slider drags gained 8–18 % image fps, a zoomed-in render with the equalizer went from
  2.25 s to 1.54 s. Needs Safari 16.4+ (other browsers and Node have had it since 2021).
- **Zoom renders only the visible region** (`RenderSize::with_region`): from a patch of
  the base demosaiced around it, with the detail stages' reach as margin (capped at
  1024 px; within a level of the whole render, `tests/regions.rs`). The equalizer's
  margin is ¾ of its reach (`equalizer::margin`): ½ was off by several levels with
  extreme curves. The page enlarges the fitted render with a CSS transform and asks for the
  region once the view has been still for 150 ms, so wheel steps and pans cost nothing
  in the pipeline. Zoomed in, the fitted render keeps the committed recipe during a
  drag, so only the region renders. Native, 1300×900 view, lens + sharpen + equalizer:
  first zoom 570–690 ms (patch ~120–230 ms), pan within the patch ~450 ms, colour slider
  ~135 ms. Browser, default recipe: first zoom ~250 ms, 100 % pan ~110 ms, exposure drag
  at 100 % ~22 fps through the pool. With the equalizer on, its margin at 100 % (~380 px
  around a ~1300×900 view) is most of the cost: in wasm, a first zoom takes ~1.2 s and a
  pan ~1 s (2.25 s and 2 s before SIMD and the ¾ margin). Next step would be the
  equalizer itself (~140 ns/px native, 8 bands of 5-tap edge-aware passes).
- **Diffuse steps split by channel across the pool** (2026-11-11). Diffuse's channels
  never mix, so before a render the pipeline worker takes each uncached diffuse step as
  a job (`Developer::next_diffuse_job`: its three planes, prepared), diffuses two
  channels on pool workers and one itself, and hands them back (`provide_diffuse`); the
  render uses them. Same pixels (`tests/diffuse_jobs.rs`). Browser, 1024×683 fitted
  render, 16-thread laptop: AA filter 241 → 209 ms, denoise fine 1091 → 437 ms, lens
  deblur medium 1693 → 665 ms, add local contrast 4286 → 1516 ms. Needs a pool (6+
  hardware threads); without one, the developer diffuses them itself as before.
- **Diffuse's region margin follows how diffusion spreads** (2026-11-11). Zoomed in, a
  region was developed with diffuse's full theoretical reach (iterations × one
  iteration's), capped at 1024 px: 100 % views of iterated presets diffused ~12× the
  visible pixels, with twice the bands of a fitted render. Now the margin is one
  iteration's reach × max(1, ½·√iterations) (`DiffuseOp::reach`), and bands whose weight
  leaves them next to nothing (coefficients < 1e-4) are skipped, which halves the reach
  of each. Probed at 100 % on a 1800×1600 crop for every kind of built-in preset:
  identical in 8 bits at ½·√iterations; ⅓ was 1–2 levels off, and without the
  one-iteration floor, "fast sharpness" (1 iteration, radius 128) was too. Native,
  single thread, 1024×683 region at 100 %: denoise fine 25.6 → 1.6 s, lens deblur
  medium 21.0 → 3.7 s, AA filter unchanged (~0.45 s). Add local contrast stays ~22 s:
  its bands span hundreds of pixels at 100 %, so its margin is still the 1024 px cap.
  Left for it: keep the diffused area around the view while panning, or show the view
  without the widest steps first.
- **Full-resolution demosaic reads each photosite once** (it used to normalise every
  neighbour again, ~20 times per pixel): patches and full-size exports are 2–3× faster,
  bit-identical.
- **Masks** (roadmap 4.5). Native, 2400×1600, Sony ARW, with lens correction: a masked
  point slider drags at +4 % over unmasked (~470 vs ~455 ms here); moving a mask's
  shape costs ~50 ms over a point render; adding a 40 px edge-aware gradient ~250 ms
  once. What got it there: the detail stage isn't redone when only masks change (its
  key holds the masked steps' drawn parts); unchanged planes are reused; the guided
  filter's box means run along rows in f32 with f64 running sums (the column pass was
  cache-hostile, ~500 → ~150 ms); plane resampling maps positions exactly on a 16 px grid
  aligned to the frame and interpolates (lens mapping per pixel was ~110 ms for a
  full-frame gradient), skipping blocks that can't reach the shapes; a masked step runs
  as mask values, then the step on a copy, then the blend (three independent loops);
  the generic chain matches each step's type once per chunk rather than per pixel
  (which also speeds up recipes with repeated kinds); and hue uses a 4096-entry table
  over the "diamond angle" instead of `atan2`. A hue range is still the dearest part
  (~+20 % of a point pass). A feathered mask with ranges is computed with the spatial
  stages (its input through the point modules before it, then the guided filter): its
  range sliders, and point sliders before it, cost ~+200 ms at 2400 px and fall back to
  the draft while dragging. So does a mask whose ranges combine otherwise than by
  intersecting after its shapes (roadmap 4.22: `Mask::splits`), feathered or not, and the
  GPU doesn't measure it (`next_mask_job` takes split masks only).
- **Incremental primaries table**: see above. It's bit-identical to a full build
  (`updates_match_full_builds`).

## Pool size: CPU contention, not main-thread work

With 8 workers the colour scenarios went over the 50 % `mainBusy` budget (43–58 %), even
though the main thread did no more work per frame. Even skipping drawing entirely only
saved ~3 %. The main thread's tasks simply ran slower: they shared physical cores with
busy workers, and all-core load lowers the turbo clock. Measured:

| workers | mainBusy, colour scenarios | exposure / filmic fps |
| ------- | -------------------------- | --------------------- |
| 8       | 43–58 %                    | 30 / 24               |
| 6       | 42–56 %                    | 28 / 22               |
| 4       | 39–46 %                    | 22 / 17               |

UI fps (60) and input latency were fine in every configuration: `mainBusy` is a proxy.
The pool uses `min(4, hardwareConcurrency / 2 − 1)` workers, and none below 6
hardware threads. Re-measure on other machines before changing it.

## Tried and rejected

- **Baking the whole point chain into one 3D LUT** (so it could be applied at full
  size): only ~2× faster than the exact chain (~40 ns/px applying, 13 ms to build at
  33³, 100 ms at 65³). Accuracy was also poor: at 65³, 99 % of pixels within 2–7 levels
  but outliers up to 55, worse at 33³. Saturated colours and channels near zero fall
  between log-grid nodes. Filmic's own LUT works because its input is narrower.
- **Guided upsampling** (applying the draft's colour change to the last full frame):
  it still needs a full-resolution pass per frame, about the cost of a LUT, and it
  fringes at colour edges.
- **Building the primaries table once and broadcasting it to the pool**: no lower
  latency. Without shared memory every worker needs its own 6 MB copy, and posting it
  to N workers costs about as much as building it. Building a slice per worker and
  exchanging slices has the same problem. The duplicated builds waste CPU, not time.
- **Keeping frames out of React** (drawing from a callback, render time written
  straight into the DOM): no measurable `mainBusy` change, so it was reverted. Frame
  commits are not where the main thread's time goes; pointer-move renders are.

## AVIF renders (2026-11-16)

The library's renders (roadmap 7.11), on the Sony golden RAW, matched to the JPEGs they
replace by SSIM (ffmpeg's `ssim` against a lossless render):

|                  | JPEG                           | AVIF (sharp 0.35, effort 2, 4:2:0) |
| ---------------- | ------------------------------ | ---------------------------------- |
| 2048 px preview  | q88, 1.14 MB, 0.35 s (in wasm) | q60, 517 KB, ~1.4 s on one core    |
| 480 px thumbnail | q82, 43 KB                     | q65, 28 KB, ~70 ms                 |

- **ravif (rav1e) in wasm**, the pure-Rust option: about as fast as native without asm
  (simd128 helps), but 3.2 s for the preview at speed 10 (8.6 s at speed 8), and 0.9 MB
  more wasm, which the browser downloads too. Rejected for sharp.
- **sharp's effort 4** (its default) takes ten times longer than effort 2 for a file
  about 5 % smaller. 4:4:4 at the same quality is ~2× the size for the same SSIM gain.
- **Loupe tiles** stay JPEG: they're rendered on demand, a 512 px tile renders and
  encodes as JPEG in 57 ms in wasm, and AVIF would add ~95 ms; they're cached in the
  browser, not stored.
- The render queue's figures (`render_stats`) are what to watch: a version took 2.4 s
  on average locally before; AVIF adds the encode time above (~1.1 s more per preview
  than JPEG on one core).

## The point pass on the GPU (spike, 2026-12-16)

Roadmap 2.8. Can a shader take over the point pass (exposure … filmic) from the pool,
and match it? A spike (commit `a931475`: `spikes/gpu/`, data from `examples/gpu_spike.rs`,
removed since) ports the
default recipe's chain to a WebGL 2 fragment shader: exposure (with the push), colour
calibration (as shot, CAT16, gamut 1), colour balance's saturation and brilliance (dt UCS),
and filmic through its 65³ table, to 8-bit sRGB. The shader mirrors the Rust code line by
line (same `log2_fast`/`exp2_fast` bit tricks, same evaluation order, tables read with
`texelFetch`, never filtered), and takes its parameters and tables from the compiled
`PointOps` (`ops::point::gpu`), so the CPU keeps building everything that is
precomputed. It's compared, on the same spatial image, with the developer's render and
with the wasm `PointRenderer` (one pool worker's work) in the same browser.

Apple M3 Max, on battery in Low Power Mode (absolute CPU numbers are ~2× slower than
on mains), headless. A GPU frame is a new exposure uniform, the draw, and a 1-pixel
`readPixels` that waits for it:

| Sony A7 III, default recipe | 1344×896 | 2688×1792 | 6000×4000 |
| --------------------------- | -------- | --------- | --------- |
| native, one thread          | 132 ms   | 530 ms    | 2611 ms   |
| wasm, one thread (Chromium) | 218 ms   | 881 ms    | 4325 ms   |
| Chromium, ANGLE Metal       | 2.0 ms   | 1.3 ms    | 4.5 ms    |
| WebKit, Apple GPU           | 2 ms     | 2 ms      | 10 ms     |
| Chromium, SwiftShader (CPU) | 36 ms    | 149 ms    | 734 ms    |
| upload of the spatial image | 2 ms     | 10 ms     | 51 ms     |
| full `readPixels` (sync)    | 3 ms     | 16 ms     | 71 ms     |

- **Pixels.** Identical to the CPU's, byte for byte, on WebKit and SwiftShader at every
  size, and on Chromium/Metal at 1344×896; at the larger sizes Chromium/Metal is off by
  one level in 0.02 % of pixels (Metal compiles with fast maths: contracted
  multiply-adds). Fuji X-T30 (X-Trans), Canon R6 and Nikon Z6 at 1344×896: identical on
  Chromium and WebKit. For scale, wasm itself is off native by one level in 0.002 % of
  pixels, and the developer's filmic table is off exact filmic (what exports and filmic
  drags render) by up to 11–53 levels in 1 % of pixels, depending on the photo.
- **Cost.** 100–1000× faster than one wasm thread, and still ~25–1000× faster than the
  pool's best case (4 workers). A frame at full device resolution, or the whole photo,
  costs less than the main thread's own work per pointer move. Even SwiftShader (the
  fallback of a blocklisted GPU, and CI's headless Chromium) beats one wasm thread 6×.
- **Uploads** happen only when the spatial image changes (its id, as for the pool's
  strips): 2–10 ms at screen sizes. Filmic's table uploads in 0.2 ms. Reading the frame
  back synchronously costs more than drawing it: whatever reads frames (scopes) must read
  asynchronously (pixel buffer and fence) or reduced.
- **Compiling** the program took 9–180 ms (cold, varying): compile a recipe's program
  once, before it's needed, and keep values in uniforms so drags never recompile.
- Not tried: Firefox (Playwright's build doesn't start in this environment), an
  integrated GPU (the i9 laptop's Intel UHD), phones. Measure those before deciding the
  pool's fate.

What it would take, and what's left of the point pass to port, is in the roadmap's 2.8.

### In the developer (2.8 step 1)

The pipeline worker renders the point pass with WebGL 2 (`develop/gpu/`) whenever its
chain is covered and the spatial image is cached, ahead of the pool: an `OffscreenCanvas`
of its own, the spatial image uploaded when its id changes, tables by key, one program
per chain shape. It reads the frame back (synchronously) into the `ImageBitmap` the page
gets as before, so scopes, overlays and the picker are unchanged. Chains not
covered (`GpuPass::new`'s refusal, or `gpu::refusal` before compiling anything), no
WebGL 2, a lost context or any error go to the pool as before. `localStorage.gpu = 'off'`
(the switch in the render time's panel) turns it off; renders say which engine drew them (`Frame.engine`).

Wrong colours turn it off too: a driver can compile the shaders to something else without
any error (reported 2026-12-23: photos pink on an AMD GPU through Direct3D 11, Firefox 162, which hides which one: "R9 200 Series, or similar";
only SwiftShader and Metal had been checked). Before a kind of pass draws a photo's first
frame, it renders 1024 known pixels, compared with `GpuPass.renderOnCpu` (`gpu/check.ts`).
What was wrong is in the console and in the report the render time opens, to find the
cause from.

It wasn't that card: every browser on Windows did it on WARP, Direct3D 11 in software
(`gpu-windows.yml`). ANGLE's HLSL was a faithful translation, so it's most likely
Direct3D's compiler (fxc): with matrices handed to functions as `vec3[3]`,
`mulv(a, mulv(b, v))` came out wrong, each `mulv` alone right. Matrices are `mat3` now, and
no function of the point pass takes an array: keep it so. The mask's saturation values were
wrong there too, their stops read at a computed index (`v_stops[i + 1]`).

To find such a fault: `node scripts/gpu-diagnosis.ts out.html` (in `apps/web`) makes one HTML file to
open on that computer, from disk. It runs the app's own GPU code against the CPU's bytes,
then, for recipes that come out wrong, the shader with one suspect construct at a time
written another way (`VARIANTS`: one that cures it names the fault) and the value of each
statement against SwiftShader's. `gpu-windows.yml` runs it in Windows browsers, on WARP
(Direct3D 11 in software), when the shaders change; an actual card's driver isn't tested.

`npm run test:perf`, exposure drag, M3 Max on mains (`PERF_GPU=off` for the pool):

|                     | pool (4 workers) | GPU  |
| ------------------- | ---------------- | ---- |
| image fps           | 26               | 60   |
| worker ms per frame | 36.5             | 7.6  |
| main thread busy    | 30 %             | 36 % |

The worker's 7.6 ms is mostly the readback and the bitmap, not the draw. Frames coming
that fast moved the cost to the main thread: each one committed React state, and the
developer's render (Chakra's style resolution, as ever) took 57 % of it at 74 frames a
second. Two changes keep it in check: `useRenderLoop` starts renders at most 60 times a
second, and a frame placed like the one shown, with a newer render already queued, goes
straight to its canvas (`present`) without a commit; the last frame of a drag is
committed as before. `PERF_TRACE=regex` and `PERF_PROFILE=regex` (an unminified build)
print where the main thread's time goes during a scenario's drag.

Colour calibration and colour balance are covered with every setting (2.8 step 2: log
mixes, the gamut table, grey, the mixers, hue, chroma, vibrance, strength), and so are
colour primaries (its two 64³ tables as RGB32F 3D textures, uploaded again when the
table changes) and the tone curve without preserving detail (every norm, linked or per
channel), all identical to the CPU on SwiftShader and on Metal. A primaries hue drag
went from 18.5 to 58 frames a second (worker 53 → 15 ms, building and uploading the
table included).

Filmic runs exactly too: its table where the developer has built one and the pixel is
within it, `apply_compressed` otherwise (Yrg, the curve as a texture, the gamut checks).
That covers its drags, which never reach a table (the developer builds one only for
settings rendered twice), and highlights past the table, which the CPU used to fill in.
A filmic contrast drag went from 22.5 to 59 frames a second (worker 9 ms). Recipes
without filmic get a linear output (matrix, clamp, encode). Not covered yet (the pool
renders them): creative LUTs.

Masks run too (2026-12-17): any chain of steps (several instances of a kind, in any
order), each through its mask (`MaskStage::eval`: the ranges' tables, saturation and hue
in u′v′, invert, opacity, a mask feathered whole) and blend mode (all twenty). The drawn
planes come with the spatial image, as the pool's strips do, and go up as one
`R32F` 2D array texture; every mask's tables are one texture, since Metal allows 16
samplers a program and the golden masks recipe declared 17 with a table per mask. A
program declaring more samplers than the GPU has renders on the CPU, frame by frame
(`TooManyTables`), rather than turning the GPU off. A masked exposure at 1344×896: one
GPU frame 13 ms (uploads included) against 180 ms on one wasm thread.

The tone curve preserving detail runs too: its mask's statistics are two of those planes,
blended with the pixel's norm as `Local::blend` does. And tables share textures: every 1D
table of a frame (gamut tables, weights, gains, filmic's curve, the encoding, the masks')
goes into one f32 and one RGB texture at offsets (`BindContext.rows`), re-uploaded when
any of their keys changes, and colour primaries' two 3D tables are one texture. A program
then declares five samplers, plus one per colour primaries instance, rather than up to
four per instance: three colour balances, two primaries and two tone curves with masks
had needed more than Metal's 16.

Overlays that read an instance's input (the mask, one of its parts alone or its values,
the tone curve's view, a colour balance range) cost more than the frame they cover: each
frame, the CPU ran the point modules before the instance again (65 ms natively at
1344×896, about twice that in wasm), then painted. Two changes. The developer keeps the
last instance input it made (`Developer::input`, keyed by the spatial image, the recipe
before the instance and whether it's a point kind), so a drag of the instance's own
settings reads it again: 9–12 ms natively. And on GPU frames the GPU paints them: a
second draw (`Developer::gpu_overlay`, `GpuOverlay`) runs the steps before the instance
from the spatial image and paints over the first draw's texture, read back once. The CPU
still paints clipping over that. Overlays are display-only, so they use the GPU's `log2`
and `exp`: SwiftShader gives the CPU's bytes for masks and tone curves and is one level
off on a few pixels for the rest; on Metal, a hue on a degree's edge takes the next
degree's colour.

### Display from the GPU (2026-12-17)

A GPU frame used to be read back (`readPixels`, synchronous) and made into an
`ImageBitmap` from bytes: most of the worker's 7.6 ms. Now the last draw (`gpu/present.ts`)
goes into the context's own canvas, sized to the frame, with the clipping indicators
painted there, and `transferToImageBitmap` hands the page a bitmap that never left the GPU.
Its colour space is the canvas's `drawingBufferColorSpace`. The scope reads back only its
samples: a draw of every `sampleStep`-th pixel into a small target (at most
`MAX_SAMPLES`, 0.6 MB). Clipping is ported per pixel from `clipping.rs`, on the frame's
8-bit levels with Rust's thresholds and table (`clipping::gpu_json`), and the sensor's
mask uploaded per spatial image. Stripes are looked up by diagonal from a table built in
JS (`stripeTable`): Metal's division moved fractional stripes' edges. The page still
gets bitmaps (four canvases, remounted per photo, exports and library previews read
them), so nothing changed there. Compared renders painting another recipe's overlays,
and overlays the GPU refuses, still read back and paint on the CPU.

`npm run test:perf`, M3 Max on mains, before → after (image fps, worker ms per frame):

| scenario                                 | before      | after       | pool (`PERF_GPU=off`) |
| ---------------------------------------- | ----------- | ----------- | --------------------- |
| exposure                                 | 59, 7.6 ms  | 62, 4.8 ms  | 28, 35 ms             |
| saturation under tones preserving detail | 51, 17.5 ms | 58, 14.2 ms | 14, 68 ms             |
| filmic contrast                          | 60, 9 ms    | 60, 6.4 ms  | 23, 42 ms             |
| primaries hue                            | 34, 27.6 ms | 39, 24.5 ms | 10, 98 ms             |
| equalizer mix                            | 60, 7.6 ms  | 63, 5 ms    | 21, 46 ms             |

The main thread is no less busy (40 %): it's the developer's React work, not the pixels.

Planes measured on a point module's input (a tone curve preserving detail, a mask
feathered whole) are made again whenever an earlier point module changes, and the
spatial cache was then cold: a colour balance drag under a tone curve preserving detail
rendered on the CPU at draft size (13.5 fps in `test:perf`, against 60 without the
curve). The slot now keeps an id for the image alone (`Developer::spatial_ids`), and a
draft goes to the GPU when only the planes are stale (`is_spatial_image_cached`): they're
made again from the cached image (natively at 1196×797: 3.7 ms for the tone curve's
statistics, 53 ms for a mask feathered whole, against 42 and 64 ms for the CPU draft),
and uploaded without the image. That drag: 51 fps at full size.

Creative LUTs run there too (`Looks`, after filmic on encoded sRGB): each LUT's nodes are
an integer 3D texture (red fastest, scaled after interpolating, as `Clut::eval_in`), its
mask measured on filmic's input and blended on encoded values. Filmic's table holds the
first uniform LUTs as on the CPU; the pixels it doesn't cover take the approximate
encoding (`srgb_oetf`'s table) and those LUTs. In sRGB every case gives the CPU's bytes,
on SwiftShader and Metal. In Display P3 the encoded sRGB goes back to P3 through
`powf` (`Looks::to_output`), which no GPU's `pow` matches to the bit: a level off on
fewer than 0.01 % of pixels, display-only (exports never take the GPU).

Photos rarely reach the gamut's edges, so `test:gpu` also renders every case's pass over
512×512 synthetic pixels (22 stops, negatives, greys, pairs of equal channels, zeros)
on both sides (`GpuPass.renderOnCpu`, `GpuPointPass.renderPixels`). They found what the
photo didn't: colour balance's gamut lookup used `57.29578` for 180 / π, where Rust
folds `180.0 / PI` to a float one bit away, and the bin moved for a few hues. Literals
that are Rust expressions come in as values computed by Rust (`degrees`).

Shader compilers rewrite float arithmetic that Rust doesn't: ANGLE on SwiftShader turned
`x / 3.0` into a multiplication by a third, and `i * (1.0 / norm)` into `i / norm`, each
a rounding away from Rust (calibration's colourfulness was off by one level in 75 pixels
of 1.2 M). A constant that takes part in such a rewrite comes in as a uniform (`$one`,
`$three`), which the compiler can't fold. To find such a difference, render the suspect
function's intermediate values to an `RGBA32F` target and compare them with the Rust
arithmetic emulated in JavaScript (`Math.fround` after each operation is exact for
`+ - * /` and `sqrt`): it points at the operation in one run.

### Diffuse on the GPU (2026-12-17)

The first spatial stage on the GPU, in WebGPU compute (`develop/gpu/diffuse.ts`). It
takes the seam the pool already had: `Developer::next_diffuse_job` gives a step's
prepared planes, and `provide_diffuse` takes them back diffused. Rust compiles the step
(`DiffuseOp::gpu`: the bands' coefficients, the filter, `fast_exp`'s constants); three
shaders mirror `decompose`'s column and row passes and `Kernels::chunk`, in its order,
with the squared ratios summed inline rather than as a plane. One channel at a time
through the same buffers (the plane, the column pass, the low pass ping-ponged, a detail
band per scale), one submission per iteration (a long command buffer can trip a GPU's
watchdog), read back once at the end with `mapAsync`.

On SwiftShader the diffused values are the CPU's bit for bit, for every built-in preset,
iterations and all: the expectation that iterated float sums couldn't match was wrong.
On Metal, which fuses multiply-adds, renders are at most a level off (two for the 50
iterations of "Simulate line drawing") in under 0.03 % of values. Its outputs were first
handed over as inexact, for display only, final renders, exports and measures diffusing
again on the CPU; since 2026-12-18 they're used as they are everywhere (a level nobody
sees in a photo isn't worth the CPU's time), like raw denoise's. `npm run test:gpu-diffuse`
checks both, and that handing the CPU's own planes over changes nothing.

Each preset at 1344×896 on the golden Sony ARW (`test:gpu-diffuse` with `WEBGPU=gpu`),
M3 Max: the GPU against one wasm thread (the pool splits a step's three channels over
three):

| preset                 | iterations, bands | GPU    | CPU, one thread |
| ---------------------- | ----------------- | ------ | --------------- |
| Sharpen demosaicing AA | 1, 2              | 9 ms   | 107 ms          |
| Lens deblur: medium    | 16, 3             | 21 ms  | 1.6 s           |
| Add local contrast     | 10, 9             | 35 ms  | 3.3 s           |
| Dehaze                 | 10, 8             | 32 ms  | 2.7 s           |
| Denoise: coarse        | 32, 3             | 34 ms  | 2.9 s           |
| Simulate line drawing  | 50, 6             | 108 ms | 11.7 s          |

In the developer (`/develop`, 1600×1000 window), applying "Add local contrast" diffused
the fitted render's step (890×753) in 38 ms on the GPU and 439 ms on the pool; the draft
before it in 116 ms (the first job, pipelines compiling: they're now compiled when the
worker starts) and 809 ms.

When comparing renders, compare at final quality (`renderFinal`): interactive renders
take filmic exactly on its settings' first render and through its 3D table after, so two
developers that rendered different things before can differ by a level, and at
saturated colours by more (16 levels on a few pixels of the golden photo).

### Raw denoise on the GPU (2026-12-17)

The second spatial stage in WebGPU compute (`packages/pipeline/src/gpuDenoise.ts`), through the seam
the denoise pool had (`next_denoise_tile`/`provide_denoise_tile`). Only the nets moved:
`denoise::TileRun` runs a tile a step at a time, asking for each `Model::forward` (the
coarse net, then the fine one) and doing the rest (σ map, binning, the coarse guide, the
low band's anchor) on the CPU. Rust describes the nets (`nn::Model::gpu`: every
convolution as offsets into the weights, uploaded once per model) and sends GELU's
`fast_erf` coefficients, so no constant is retyped. It runs on the pool's own GPU worker,
one tile at a time, not on the pipeline worker: a tile's planes are a few hundred MB, and
a worker's wasm memory never shrinks.

A convolution starts from its bias and adds `w · x` in (input channel, row, column)
order, zeros past the edges as `conv3_rows` reads them, so on SwiftShader the heads are
the CPU's bit for bit. On Metal they're within 1e-5 of their range, and a photo with a
tile from each side renders at most a level apart in about 10 of 2 million values. So
the GPU's tiles are final: kept (`denoised_file`) and exported as they are. (A first version ran them again on the CPU workers afterwards, to keep and export only
the CPU's bytes: a minute and a half of every core for the large model, for differences
nobody can see in a neural network's output. Dropped.) The panel's "Denoising…" gets a
lightning badge ("GPU denoising") once the GPU has done a tile, and suggests a browser
with WebGPU when it denoises on the processor. Firefox's WebGPU takes it too, slower
than Chrome's.

Each layer is its own submit, split into bands of rows past ~4·10⁹ multiply-adds so no
dispatch runs for seconds, and tensors are destroyed once the last layer reading them is
submitted (a level's few at a time: ~1.4 GB for the large model's 1920² tiles). The
first shader was one invocation per pixel and 8 output channels, reading the input and
weights from storage: 7× one wasm thread. Tiling the 3×3 convolutions (most of the work)
in workgroup memory, each workgroup loading an input patch and its 8 channels' 9 taps per
input channel and each invocation computing 2 pixels, made it 4–7× faster again. 2 pixels
× 16 channels was no faster (and wastes half on the quarter models' 8 channels); 4 × 16
was 5× slower (registers spill).

A tile of the golden Sony ARW (1536² and its margin), M3 Max (`test:gpu-denoise` with
`WEBGPU=gpu`), against one wasm thread (the pool runs six):

| model          | GPU    | CPU, one thread |
| -------------- | ------ | --------------- |
| quarter-single | 0.07 s | 2.4 s           |
| quarter-multi  | 0.19 s | 5.1 s           |
| half-single    | 0.19 s | 9.0 s           |
| half-multi     | 0.35 s | 13.5 s          |
| large-single   | 0.67 s | 35.6 s          |
| large-multi    | 0.93 s | 47.0 s          |

The photo has 12 tiles: the large model's denoising shows after ~11 s instead of ~95 s on
the pool. In the developer (`/develop`), switching raw denoise on (quarter-multi, the
default) showed the denoised photo after 3.8 s, model loading included, where the pool
took ~19 s.

### Contrast equalizer and glow on the GPU (2026-12-18)

The third and fourth spatial stages in WebGPU compute (`develop/gpu/equalizer.ts`,
`develop/gpu/glow.ts`), through the diffuse seam made generic: `next_detail_job` gives
any detail step the caller can compute (with `gpu`, the equalizer's and round glows'
too), and each kind has its `provide_*`. What's cheap and per pixel stays in Rust, so the
shaders have no transcendental to mirror: the equalizer's job is its values after
`split` (log₂ luminance, colour over it) and `join` runs on the way back; a glow's is the
bright pass over the box it reaches and the image's pixels there, and comes back as
that patch with the glow added. The shaders run each band's row and column passes (the
equalizer: `tap5`'s edge-aware weights, the bands' soft threshold) and, for glow, the
halved levels, the box blurs' running sums (one invocation a row, then a column,
summing in order: slow for a GPU, but on levels a few hundred pixels wide) and the
bilinear sums, octave after octave. Streaks and motion glows sum their turned grid in
f64, which WGSL lacks: they stay on the CPU. Film grain (2026-12-18, `gpu/grain.ts`)
gets its tile from the CPU (simulated once per setting, cached) and the tables of where
each output pixel reads it (`GrainOp::gpu`): the GPU blurs (an exact kernel, or box
running sums for wide grain) and samples the tile under each cell, in Rust's order.
Strong grain multiplies pixels several times over, so on Metal a glow's level off under
it can become up to 5 (in 0.02 % of values; exact on SwiftShader).

Before any WGSL, `tests/gpu_detail_jobs.rs` runs the jobs through the shaders' arithmetic
written in Rust and requires the developer's render bit for bit (fitted, a region, a
mask, a source mask): the descriptions hold everything. Then on SwiftShader the shaders
give the CPU's bytes for every case of `test:gpu-detail`; on Metal a level off in under
0.1 % of values, two where an equalizer and two glows stack.

Natively the equalizer takes 64 ms at 2400×1600 and round glows 33 ms (475 and 175 ms
at 24 MP), so they matter most where the frame is large: zoomed in, the equalizer's
margin reaches hundreds of pixels around the view. Golden Sony ARW, M3 Max, whole
renders at final quality (`test:gpu-detail` with `WEBGPU=gpu`):

| case                                   | with the GPU | without |
| -------------------------------------- | ------------ | ------- |
| Equalizer, every curve (1800 px)       | 324 ms       | 639 ms  |
| Equalizer and two glows (1800 px)      | 412 ms       | 741 ms  |
| Equalizer and glow, zoomed in (region) | 721 ms       | 3.1 s   |
| A glow preset alone (1800 px)          | ~300 ms      | ~300 ms |

A glow alone gains nothing there: the rest of the render is most of it. Drags gain more:
the developer rendered a glow drag as a draft on the CPU (854×569, 108 ms a frame, 9
frames a second in `test:perf`), because its spatial image wasn't cached. Now, when the
geometry is and the GPU takes every detail step left (`is_detail_offloadable`), the
worker renders it full size: steps on the GPU, then the point pass there. The same drag
runs at 1196×797, 41 ms a frame (23 frames a second). `npm run test:perf` takes
`WEBGPU=gpu` for this; without it headless Chromium has no WebGPU.

### Measuring other browsers, and spatial drags (2026-12-18)

The worker times each step of a frame (`develop/timings.ts`); clicking the render time
in the status bar shows each step's median and slowest over the last 120 frames, with
the browser, screen and GPU, and copies it (phones included). `test:perf` reports the
same steps per scenario, and the sizes of the drag's renders (drafts are the smaller).

**Firefox 162 on the M3 Max** (it reports an "M1, or similar"; its timers are rounded to
1 ms), exposure drag at 1656×1104, medians in ms:

| step                    | waveform | vectorscope | no scope |
| ----------------------- | -------- | ----------- | -------- |
| pass, draw              | 1        | 1           | 1        |
| samples (sync readback) | 5        | 5           | –        |
| scope                   | 2        | 4           | –        |
| present                 | 6        | 6           | 9        |
| total                   | 15       | 16          | 10       |

Issuing the work is ~1 ms: the GPU's time lands on whatever waits for it first (the
scope's samples, else `present`). `present` costs Firefox ~6 ms of its own, likely
`transferToImageBitmap` going through memory (not confirmed), and the page then
uploads the bitmap again for P3 (`presentCanvas.ts`, not timed). The Motorola edge 50
Neo (Firefox): 15–30 ms for the same drag.

**Spatial drags**, `WEBGPU=gpu npm run test:perf` (Chromium, M3 Max, 1920×1080 window):

| drag                       | frames/s | worker ms | renders          |
| -------------------------- | -------- | --------- | ---------------- |
| glow softness, fit         | 22       | 43        | full, 1196×797   |
| diffuse 1st order, fit     | 16.5     | 56        | full             |
| glow softness, 100 %       | 4        | 253       | full, 1196×799   |
| diffuse 1st order, 100 %   | 3.5      | 266       | full             |
| grain filling, 100 %       | 2.3      | 450       | drafts (866×579) |
| diffuse under grain, 100 % | 3        | 322       | drafts           |
| _grain on the GPU:_        |          |           |                  |
| grain filling, 100 %       | 2.3      | 438       | full, 1196×799   |
| diffuse under grain, 100 % | 3.3      | 320       | full             |
| straighten, fit            | 4        | 255       | drafts (854×569) |

At 100 % a frame is ~95 ms on the GPU (`detail gpu`) and ~150 ms on the CPU around it:
`spatial image` 76 (the developer building the spatial image from the steps' outputs),
`detail job` 37–41 (preparing each step's input), `detail provide` 23, `detail take` 16. At fit the same steps are 4–7× cheaper: a region at 100 % reads full-resolution
pixels with its steps' margin, where radii are full size too. Grain, on the CPU at
first, kept every spatial drag to drafts while it was on (`is_detail_offloadable`); on
the GPU since, they render full size. A grain drag itself still spends ~160 ms in
`detail job`: each filling or size is a new tile, simulated on the CPU (Ansel's model).
A drag that switches a spatial module on while zoomed in stays a draft until released:
the step's margin changes the padded region, so the geometry for it isn't cached.

### The CPU around the GPU's steps at 100 % (2026-12-18)

`examples/detail_overhead.rs` replays the pipeline worker's loop natively (each job
handed back unchanged, so the GPU's time is left out); a Node script calling the wasm
build the same way, under `node --cpu-prof`, names the wasm functions (the worker isn't
in `test:perf`'s profiles). At 100 % with a glow, diffuse and the equalizer, the view is
1196×799 but every step ran over the padded region, 2604×2207, and:

- **Every frame ran every step**: an offloaded output was dropped once used, and the CPU
  kept none either, so a glow drag (the last step) made the diffuse and equalizer jobs
  again, copied them in and out of wasm and ran them on the GPU. Now the interactive
  developer keeps the outputs of each pass's steps but the last, by `step_key`
  (`keep_detail_steps`; exports and the server don't, at 24 MP a step is ~300 MB), and a
  pass whose steps up to a kept one have no mask starts from it. Natively a glow drag's
  CPU went from 68 to 36 ms a frame.
- **Copies**: the padded image was cloned to keep beside the cropped view (now moved),
  and an offloaded output cloned before use (now taken).
- **`spatial image` was tones' planes** (71 ms in the browser, 4 natively without
  them): `test:perf` leaves tones preserving detail on, and their statistics, measured on
  samples run through colour balance, were made over the whole padded region and cropped.
  The last planes made are now made over the view and the tone curve's reach (the same
  values there, `tests/regions.rs`): 68 → 36 ms in wasm.

| drag at 100 % (`test:perf`, GPU) | before                | after        |
| -------------------------------- | --------------------- | ------------ |
| glow softness                    | 253 ms (3.8 frames/s) | 145 ms (6.8) |
| diffuse 1st order                | 258 ms (3.8)          | 223 ms (4.2) |
| grain filling                    | 438 ms (2.3)          | 215 ms (4.8) |
| diffuse under grain              | 320 ms (3.3)          | 280 ms (3.8) |

Diffuse is the first step, so everything after it runs again. What's left is mostly
size: the glow's bright pass and patch (~70 ms in wasm) cover the padded region where
the view and the later steps' reach would do, the GPU runs each step over it too, and a
grain drag simulates a tile per setting (~120 ms). Next: each step computed only over
what the steps after it read.

### Masks feathered whole on the GPU (2026-12-18)

Reported: an exposure drag at ~400 ms a frame (Chrome; 500 in Firefox) with a colour
balance masked to a blue range, feathered 60 px. Replaying the worker's loop on that
photo and recipe in Node (`node --cpu-prof` on the wasm build), the frame's 209 ms were
the mask's input: a range mask with a feather (`Mask::feathers_whole`) is measured on its
instance's input over the whole render (`point_masks`), so the point modules before it
ran there on one thread whenever one of them changed. Colour calibration and the first
colour balance, each with a mixer, ~100 ms each; the feathering ~16 ms, the ranges ~3.
Without the feather the mask is per pixel, in the point pass: on the GPU already.

The GPU now measures it (`Developer::next_mask_job`, after the detail jobs): the steps
before the instance and the selection times the drawn part (`GpuOverlay`'s description,
as the mask overlay draws it), and the guide (`mask::guide_values`), into an RGBA32F
target read back (`GpuPointPass.measureMask`); the CPU feathers it (`provide_mask`). The
last call, which finds nothing left to measure, keeps the planes it made for the render.
`MaskJob::measure_on_cpu` is the reference; `tests/gpu_detail_jobs.rs` requires the
developer's own render from it, and `test:gpu-detail` the CPU's bytes from the GPU, but
for a level off in a few values even on SwiftShader: the steps before give the CPU's
bytes, not quite its floats, so at a few pixels in a thousand a range's table gives the
entry beside the CPU's (0.008 off, before feathering).

| exposure over a feathered range mask (`test:perf`, GPU, fit) | frame  | frames/s |
| ------------------------------------------------------------ | ------ | -------- |
| before                                                       | 127 ms | 7.5      |
| after                                                        | 52 ms  | 18.3     |

On the reported recipe the CPU's part went from 209 to ~34 ms in the Node replay. What's
left there: the feathering's box filters (~13 ms; the guided filter's six means) and
tones' statistics, whose samples go through both colour balances on the CPU (~15 ms).
Both could go the same way; the readback costs ~5 ms, the copy into wasm ~2.5.

## How to measure

- Native: `cargo run --release --example bench -- photo.ARW 2400`. It's noisy on a
  laptop (±20 %): compare runs back to back.
- Browser: `PERF_NO_BUDGETS=1 PERF_JSON=out.json npm run test:perf -w @rawtisserie/web`.
  The scenarios run in order and keep their edits. "Equalizer mix" is a point-only
  change while the curves are flat (`is_identity`), so it uses the pool.
- Main-thread breakdowns: drive the same drag with Playwright, record a CDP trace
  (`Tracing.start`, categories `devtools.timeline,v8,blink,cc`), and sum self time
  per event name on `CrRendererMain`. For JS, use `Profiler.start` on a build made
  with `build: { minify: false }` so function names survive. Do this before guessing.
  Twice here, the obvious suspect (frame commits, canvas presentation) wasn't it.

## Colour balance (2026-11-08)

Native, i9-10885H, 4 MP of random colours, `ColorBalanceStage::apply_all` alone:

| path                                  | ns/pixel |
| ------------------------------------- | -------- |
| mixers only (weights table + 3×3 mix) | ~4       |
| saturation/brilliance (dt UCS)        | ~78      |
| plus chroma/vibrance/hue (Yrg)        | ~94      |

The dt UCS path is ~13 powers in a dependent chain. Written one pixel at a time it ran
at ~400 ns/pixel: one pixel is ~800 µops, too long for the CPU to overlap the next one,
and the compiler doesn't interleave pixels on its own (an unrolled 4-pixel loop changed
nothing). What got it to ~100: branch-free code (selects, `exp2_fast` without the
`floor` libm call, no `rem_euclid`), short loops over the chunk in structure-of-arrays
scratch (`Grading::apply_all`), and powers sharing their logarithms.

Then to ~78 (same output): the gamut table's position (`atan2`) computed in its own
vectorised loop, only the table reads left scalar (15 → 4 ns); the gamut soft-clip and
the conversion back split into two loops, the lightness and log-chroma recomputed only
in chunks where some colour clipped, and the chromaticity kept unnormalised (one
division instead of three). A `found |= …` accumulated inside a loop stopped that loop
vectorising (+20 ns): test the flags in a pass of their own.

Vectorisation check: LLVM's `-C remark=loop-vectorize` didn't report most of these
loops at all, vectorised or not. Count packed (`mulps`) against scalar (`mulss`)
instructions per source line instead (`objdump -d -l` on a build with
`CARGO_PROFILE_RELEASE_STRIP=none CARGO_PROFILE_RELEASE_DEBUG=line-tables-only`).

Where the ~78 ns go: range weights and xyY ~5, forward to dt UCS with saturation and
brilliance ~30, gamut lookup ~4, soft-clip and back ~40. A 2D table over (luminance,
colourfulness) could replace the forward part (~30 → ~10–15); the rest depends on
three values (lightness, chroma and the hue's gamut edge), so a table doesn't fit it.

## Library grid scrolling (2026-11-14)

Measured in the production build at 4× CPU slowdown, scrolling 600 photos with
thumbnails 37 px a frame for 150 frames: 1.2 s of script and 4 long tasks (~470 ms)
before, ~0.5 s and one (~80 ms) after. Almost all of it was Chakra resolving style props
(emotion's `serializeStyles`), not React or the DOM:

- Cards mount by the row as it scrolls, ~10 styled elements each. `PhotoCard` is now
  plain elements styled by one global stylesheet (`photoCardCss.ts`, in `theme.ts`),
  its state in data attributes: card mounts went from ~1.4 ms to too small to show.
- Every card on screen rendered again whenever a page came in: the grid's `onClick`
  depended on the photos list. It's a stable callback now.
- So did the whole sidebar (`useLibrarySearch` returned a new object each render), the
  status bar and the app menu: memoised.
- Sizes and offsets that change while scrolling (the grid's height and top) were style
  props, each new value a new CSS rule and a restyle of the page: inline styles now.
  The grid also renders only when other rows come into range, not on every scroll event.

What's left is `LibraryPage`'s own render when a page arrives. To measure: React's
profiling build (`react-dom/profiling`) with a `__REACT_DEVTOOLS_GLOBAL_HOOK__` that sums
each fiber's `selfBaseDuration` (skipping subtrees whose `child` didn't change), and a
CDP CPU profile of the unminified build. Test data needs thumbnails: without, every card
shows a spinner, and their animations dominate the measure.
