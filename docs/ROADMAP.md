# 🍗 RAWtisserie roadmap

Written 2026-10-27, reorganised 2026-11-21. Items keep their numbers. Done ones are listed
under their milestone, with what's left of them, and their "as built" notes, which record
the decisions behind them, are in the [archive](ROADMAP-ARCHIVE.md) (since 2026-11-23); the
day-by-day log that used to open this file is in git history.

Most features (history, duplicates, autosave, presets, masks, multiple instances of a
module) depended on one thing: edits had to stop being one fixed struct and become **a
list of module instances with a history**. So the plan started with that foundation (M1),
then built on it in milestones that each ship something usable.

```
M1 Foundations ──┬─▶ M2 Workflow ........... done, but 2.8 GPU display
                 ├─▶ M3 Image quality ...... done, but 3.10 more embedded lens data
                 ├─▶ M4 Creative control ... done, but 4.2's auto-apply rules; 4.23 smart masks (depth and sky done, subject next)
                 ├─▶ M5 Compare ............ developer done; the library later
                 └─▶ M8 Library workflow ... done, but 8.15 phase 2, 8.23 exports in bands, 8.24 partial copies, 8.25 a desktop app
M6 Cloud processing ── independent; exports on the server (admins) done; step 1 (native renderer) useful on its own
M7 Hosted service ──── 7.1, 7.3, 7.5, 7.11, 7.12 (but off OVH) done; the rest before opening sign-ups
M9 Branding ────────── 1.0; fonts and /ui done, logo being tried, landing page first version; spinner, /develop page to do
M10 Responsive ─────── library on phones done; the developer after M6
```

Sizes are scope, not time: **S**, one part of the app (a fix, a control, a panel block);
**M**, a feature across a few parts (Rust and TS, the server and the app, a migration);
**L**, a feature that changes how several parts work together, with new data or a new
pipeline stage; **XL**, a new subsystem or a change to the architecture, built in phases.

## 1.0 release scope

Left for 1.0, in this order:

1. ~~M5 compare~~: the developer's done (2026-11-21); the library's isn't needed for 1.0.
2. ~~[2.6 keyboard-driven editing](ROADMAP-ARCHIVE.md#26-keyboard-driven-editing-ml--done)~~:
   done 2026-12-26. The spotlight and speed edit are the answer; no stepped sequence.
3. ~~4.16 a photo picker for multiple exposure~~: done (2026-11-22).
4. **[M9 branding](#m9--branding-ml-before-10--started)**: logo, spinner, the landing
   page at `rawtisserie.com` (the largest part), the `/develop` page, a theme check. Can go
   in any time before launch.
5. ~~[8.9 focus areas](#89-focus-areas-ml-before-10--10-part-done)~~ (moved into 1.0 on 2026-11-24):
   done 2026-11-25 (the sharpness map, its overlay in the loupe and the developer, 100 %
   crops in detail modules' preset previews); the AF point and sorting later.
6. ~~[8.17 an MCP server](ROADMAP-ARCHIVE.md#817-mcp-server-the-library-for-agents-l--done)~~ (added
   2026-11-30): done 2026-12-01. Agents search, curate, edit and mask the library, signed
   in with OAuth (claude.ai's connectors) or a scoped token; the developer follows their
   edits. Tried from claude.ai in production, through several rounds of feedback.
7. ~~Picking from the image~~ (added 2026-12-01): done 2026-12-01. A mask's ranges (4.5's
   eyedropper) and colour calibration's light from a neutral area.
8. ~~[8.21 imports through the MCP server](ROADMAP-ARCHIVE.md#821-imports-through-the-mcp-server-ml--done)
   and [8.20's merge tool](#820-raw--jpeg-pairs-and-per-photo-changes-in-one-step-ml)~~ (added
   2026-12-04): done 2026-12-04. An agent uploads RAWs from the user's computer and merges
   them over their JPGs in one job (39 photos tagged `workflows|need-raw` were waiting for
   it). Tried in production the same day: the 39 RAWs imported and merged. It found two
   bugs, fixed: the sidebar's facets failed on the imports' new column, and
   `finish_import` outlasted the client's timeout and lost its pairs on a second call.

Done for 1.0: raw denoise (3.5), lensfun (3.6), diffuse and sharpen (3.7), perspective
(3.8), tone curve and tone equalizer (4.6, 4.10), colour balance RGB (4.7), 3D LUTs
(4.8), frame (4.9), the mask UI (4.13, called done 2026-11-21), the library workflow
(8.1–8.5, 8.11), the library on phones (10.1).

Not decided for 1.0: M6 cloud processing, the rest of M7 (7.1, needed for a hosted
launch, is done), 4.2's auto-apply rules.

## After 1.0

1. M6 cloud processing. Step 1 (the native renderer) is useful on its own: server-side
   exports, faster denoise. Move it earlier if slow-hardware users become a priority.
2. M7 before opening sign-ups: 7.4 lazy re-renders, then 7.9
   plans and billing. 7.2 and 7.7 once storage and database costs are worth the
   complexity; 7.8 can start any time; 7.10 only at a few hundred TB.
3. Smaller open items, any time: 3.10, 4.2's auto-apply rules, 8.15 phase 2, the
   "Not done" and "Later" notes beside done items, [Performance](#performance) and
   [Cross-cutting](#cross-cutting) (rawler from a release, the slider perf
   budget, render queue fairness).
4. [8.16 subject detection](#816-subject-detection-l-after-10): faces, eyes and
   subjects, which 8.9's focus area waits for.
   Search by description, its first part, is built (2026-12-12).
5. **Possible directions, from an agent editing through MCP** (2026-11-30, not planned):
   what it missed for a film look, kept as ideas to weigh rather than commitments.
   - ~~**Film grain**~~: done 2026-12-10 (4.19), before exposure rather than after filmic.
   - **Colour wheels for colour balance's ranges**: a hue and strength per range (like
     darktable's 4 ways tab), as another way to set the shadows/mid-tones/highlights
     mixers, which are powerful but hard to aim. A view of the same parameters, not a
     new module.
   - **Adjusting by hue**: calm one colour, shift another (darktable's colour equalizer);
     colour primaries covers part of it.
   - **Dehaze.**
   - ~~**Glow from a mask's source only**~~: done 2026-12-05 (4.18), for diffuse too.
   - **Despeckling range masks**: a range mask picks up noise (speckles where noise or
     vignetting push saturation into the range); a minimum region size or a despeckle
     setting would clean it in one step.
   - Already there, but not found by the agent: halation is glow's (4.12), frames are
     the export's (4.9), and a vignette is the built-in Vignette preset (an exposure
     instance, masked). No dedicated vignette module (decided 2026-11-30): the masked
     exposure is the way, with better presets if needed.
   - ~~**Exports through MCP**~~ ("a 4:5 JPEG at 2048 px for socials"): done for admins
     2026-12-07 (`export_photos`, M6), up to 50 photos at once.

---

## M1 — Foundations

Done (details in the [archive](ROADMAP-ARCHIVE.md)):

- [1.1 Recipe v3: a list of module instances](ROADMAP-ARCHIVE.md#11-recipe-v3-a-list-of-module-instances-l--done)
- [1.2 Library data model: photos, versions, history](ROADMAP-ARCHIVE.md#12-library-data-model-photos-versions-history-m--done)

---

## M2 — Workflow

Done (details in the [archive](ROADMAP-ARCHIVE.md)):

- [2.1 Autosave, no Save button](ROADMAP-ARCHIVE.md#21-autosave-no-save-button-s--done)
- [2.2 History stack](ROADMAP-ARCHIVE.md#22-history-stack-m--done)
- [2.3 Duplicates](ROADMAP-ARCHIVE.md#23-duplicates-sm--done)
- [2.4 Over/under-exposure indicators](ROADMAP-ARCHIVE.md#24-overunder-exposure-indicators-sm--done)
- [2.5 Slider feel](ROADMAP-ARCHIVE.md#25-slider-feel-m--done)
- [2.6 Keyboard-driven editing](ROADMAP-ARCHIVE.md#26-keyboard-driven-editing-ml--done): the
  spotlight and speed edit (decided 2026-12-26: no stepped sequence).
- [2.7 Colour picker, always on](ROADMAP-ARCHIVE.md#27-colour-picker-always-on-ml--done).
  Not done: pins kept across sessions, a readout next to the pointer.

### 2.8 The developer's image on the GPU, and P3 in Firefox (L)

> **Display P3** done 2026-12-16: on a wide-gamut screen the developer renders for P3
> and tags its bitmaps `display-p3` (`develop/displaySpace.ts`), in Chrome, Edge and
> Safari. **In Firefox** 2026-12-18: checked by eye on a P3 screen (Firefox 162), it
> shows a bitmap tagged P3 as sRGB on a `bitmaprenderer` canvas, whatever made it, and
> says no screen is P3 (`color-gamut`, CSS colours clamped); only a WebGL canvas of the
> page tagged `display-p3` shows P3. So there the developer's frames are uploaded to one
> and drawn (`develop/presentCanvas.ts`: one upload and one draw a frame, the worker
> leaving CPU frames untagged), and P3 is offered in the status bar, not chosen by
> default. `npm run test:present` forces it on in Chromium and requires the same
> pixels as handing bitmaps over. Firefox drops the test of the browser once its
> bitmaps keep their space.

Draw the image with WebGL (or WebGPU) instead of a `bitmaprenderer` canvas. Two reasons:

- **Performance.** The point pass (exposure … filmic, LUTs) as a shader over the cached
  spatial image, rather than wasm on the pool, would make colour edits cheaper still.
  `PointRenderer` must keep giving exactly what `Developer::render` does, so a shader
  path needs a check of its own against it (or stays for drafts only).
- **P3 in Firefox.** WebGL's `drawingBufferColorSpace = 'display-p3'` ships in Firefox
  since 132; a WebGL display would show P3 there today. WebGPU's P3 canvas isn't in
  Firefox yet.

> **Spike** 2026-12-16 ([PERFORMANCE.md](PERFORMANCE.md#the-point-pass-on-the-gpu-spike-2026-12-16),
> commit `a931475`): the default recipe's point pass as a WebGL 2 fragment shader renders
> a frame in ~2 ms at 1344×896 and ~5–10 ms for the whole 24 MP photo (M3 Max), against
> 218 ms and 4.3 s for one wasm thread, and gives the CPU's pixels byte for byte (WebKit,
> SwiftShader; Chromium on Metal is off by one level in 0.02 % of pixels at large sizes).
> So the shader needn't stay for drafts only: it can show every frame, checked against
> `PointRenderer` like the pool is.

Decided by the spike:

- **WebGL 2**, not WebGPU, for the point pass and the display: per-pixel work needs no
  compute, integer textures and `floatBitsToUint` carry the bit tricks, every browser
  has it, and it gives P3 in Firefox. WebGPU is for later spatial stages (compute,
  shared memory), once Firefox has its P3 canvas.
- **The CPU still compiles the stages**: the shader takes its parameters and tables from
  `PointOps` (`ops::point::gpu::GpuPass`), never from the recipe, so everything
  precomputed (filmic's table, colour balance's weights, primaries' grid) stays one
  implementation. The shader mirrors only per-pixel arithmetic, in the Rust order with
  its fast maths: another mirror to keep, checked like the others.
- **Parity check**: a browser check renders the golden recipes both ways on the same
  spatial image and requires identical bytes on SwiftShader (what CI's headless Chromium
  gets) and at most one level on a GPU.
- **The picker** keeps reading `Developer::sample` (same pixels). **Scopes** need the
  frame back: read asynchronously (a pixel buffer and a fence) or a reduced copy; a
  synchronous full read costs more than the draw (3 ms at 1344×896, 16 ms at 2688×1792).

The plan:

> **Step 1** done 2026-12-16 ([PERFORMANCE.md](PERFORMANCE.md#in-the-developer-28-step-1)):
> the pipeline worker draws the point pass with WebGL 2 when the chain is covered, the
> pool otherwise; the exposure drag went from 26 to 60 frames a second. It reads frames
> back into the same `ImageBitmap` rather than owning the page's canvas, so scopes,
> overlays and the picker didn't change; drawing to the page's canvas (and P3 in
> Firefox) is left for when the readback matters. `npm run test:gpu` checks parity.
>
> **Display from the GPU** done 2026-12-17 ([PERFORMANCE.md](PERFORMANCE.md#display-from-the-gpu-2026-12-17)):
> frames are no longer read back. The GPU draws the finished frame, clipping indicators
> included, into its own canvas and hands the page an `ImageBitmap` of it
> (`transferToImageBitmap`); the scope reads back only its samples. The page's canvases
> stay as they are: there are four, remounted per photo, and exports and the library
> read bitmaps. Worker time per exposure frame 7.6 → 4.8 ms. P3 in Firefox needed more
> (see Display P3 above).

1. The pipeline worker owns the canvas (`transferControlToOffscreen`) and a WebGL 2
   context; it uploads the spatial image when its id changes (2–10 ms at screen sizes),
   the tables when they change, and draws: no `ImageBitmap` to transfer. A chain the
   shaders don't cover yet, no WebGL 2, or a lost context renders on the pool as today
   (`describe` returning why is that gate). One program per chain shape (kinds, masks,
   LUTs), compiled ahead of its first frame (9–180 ms) and keyed; values in uniforms.
2. Port what's left, each with its parity case: ~~calibration's log mix, gamut table and
   grey (S); colour balance's mixers, log mix, chroma, hue, vibrance and strength (S–M)~~
   (done 2026-12-16, identical on SwiftShader and Metal);
   ~~primaries (its 64³ grid as a 3D texture, re-uploaded on a hue drag) (S–M); the tone
   curve~~ (done 2026-12-16: a hue drag 18.5 → 58 fps) ~~and its planes (M)~~ (done 2026-12-17); ~~masks (ranges, the hue table, drawn planes as textures,
   blend modes) (M–L)~~ (done 2026-12-17, identical on SwiftShader and Metal); ~~filmic exactly, for its drags and pixels past its table (M)~~ (done
   2026-12-16: a filmic contrast drag 22.5 → 59 fps; recipes without filmic too); ~~creative
   LUTs and their masks (S–M)~~ (done 2026-12-17: sRGB identical, Display P3 a level off at most); ~~output spaces, P3 (S)~~ (done with step 1); ~~the overlays painted over the frame
   (masks, tones) as a pass of their own (M)~~ (done 2026-12-17); ~~clipping (S)~~ (done 2026-12-17, with the display).
3. With frames at a few ms, colour edits render at the full device resolution (DPR
   included) every frame; drafts remain for spatial edits. Measure an integrated GPU (the
   i9 laptop's) and a phone, and Firefox, before the pool loses its point work.

Then the spatial stages (diffuse, equalizer, glow, demosaic, raw denoise) in WebGPU
compute. Their results are used as they are, exports included: a level off on some GPUs
doesn't matter in a photo, and the server should run them on a GPU too once it has one.

> **Diffuse** done 2026-12-17 ([PERFORMANCE.md](PERFORMANCE.md#diffuse-on-the-gpu-2026-12-17)):
> the pipeline worker runs diffuse steps on the GPU (`develop/gpu/diffuse.ts`) before the
> pool, through the pool's seam (`next_diffuse_job`/`provide_diffuse`): "Add local
> contrast" 439 → 38 ms in the developer, presets 10–100× faster than a wasm thread.
> Iterated float sums do match: identical on SwiftShader, within a level on Metal (two
> for 50 iterations), so its outputs are used as they are, exports included (at first
> they were display only, exports diffusing again on the CPU: dropped 2026-12-18).
> `npm run test:gpu-diffuse`.

Next, decided so far:

- **A seam per stage, not a GPU pipeline yet.** Each stage takes its input from the
  developer and hands back its output (`next_*_job` → GPU → `provide_*`),
  like diffuse: no texture sharing between WebGPU and the WebGL point pass, and the
  caches, regions and masks stay the developer's. A readback per stage costs a few ms
  next to seconds of CPU. Only once several stages are on the GPU does keeping the
  image there (and moving the point pass to WebGPU) pay.
- ~~**Raw denoise** (M)~~ done 2026-12-17 ([PERFORMANCE.md](PERFORMANCE.md#raw-denoise-on-the-gpu-2026-12-17)):
  the nets of each tile on the pool's GPU worker (`packages/pipeline/src/gpuDenoise.ts`), the rest of
  the tile on the CPU (`denoise::TileRun`): ~50× one wasm thread, the large model's 24 MP
  photo in ~11 s instead of ~95 s on the pool. Identical on SwiftShader, within a level
  in a few values on Metal, so its tiles are final: kept and exported as they are.
  `npm run test:gpu-denoise`.
- **The GPU stages on the server** (M, when a server has one: localhost does,
  production doesn't yet): as much as possible there, as in the browser. Raw denoise
  first: `GpuDenoiser` (`@rawtisserie/pipeline/gpu-denoise`) takes any WebGPU `GPU` and
  runs a whole tile (`denoiseTile`); give it one from Dawn's Node bindings (the `webgpu`
  package) in the export worker (`exports/worker.ts`, which today denoises every tile on
  one CPU thread, `denoiseNow`), behind a setting, falling back to the CPU when it throws
  `GpuDenoiseError`. Then library previews could denoise too (they never do today), and a
  larger default model costs the server little. The detail steps next: `GpuDiffuser`,
  `GpuEqualizer` and `GpuGlow` (`develop/gpu/compute.ts` with them) move to
  `@rawtisserie/pipeline` the same way, for the render, zoom and export workers (each
  stage's seam, `next_*_job`/`provide_*`, works there as in the pipeline worker).
- ~~**Equalizer and glow** (M each)~~ done 2026-12-18 ([PERFORMANCE.md](PERFORMANCE.md#contrast-equalizer-and-glow-on-the-gpu-2026-12-18)):
  `next_detail_job` gives any detail step (diffuse becoming a case of it); the GPU takes
  the equalizer's bands (`develop/gpu/equalizer.ts`) and round glows' levels, blurs and
  sums (`develop/gpu/glow.ts`), the per-pixel log and exp staying in Rust. Identical on
  SwiftShader, within a level (two where steps stack) on Metal; `npm run test:gpu-detail`.
  Zoomed in, the equalizer's margin no longer costs seconds (3.1 → 0.7 s).
- ~~**Grain** (S–M)~~ done 2026-12-18 ([PERFORMANCE.md](PERFORMANCE.md#contrast-equalizer-and-glow-on-the-gpu-2026-12-18)):
  the tile is simulated on the CPU (cached per setting) and the GPU blurs the image and
  samples the tile (`develop/gpu/grain.ts`, `GrainOp::gpu`), so grain no longer keeps
  every spatial drag under it to drafts (diffuse under grain at 100 %: full size).
  Identical on SwiftShader; `npm run test:gpu-detail`. A grain drag still simulates a
  tile per setting on the CPU (~160 ms at 100 %).
- ~~**Masks feathered whole** (M)~~ done 2026-12-18 ([PERFORMANCE.md](PERFORMANCE.md#masks-feathered-whole-on-the-gpu-2026-12-18)):
  a range mask with a feather is measured on its instance's input, the point modules
  before it over the whole render: on one wasm thread, whenever one of them changed (an
  exposure drag over a feathered blue range after two colour balances with mixers: ~400
  ms a frame). The GPU now runs those modules and the selection (`next_mask_job` →
  `GpuPointPass.measureMask` → `provide_mask`, WebGL), the CPU feathers it: 127 → 52 ms
  in `test:perf`. Left on the CPU (S–M each): **the feathering** (box filters, ~13 ms at
  1196 px), and **tones' statistics**' input (its samples through the modules before it,
  ~15 ms with two colour balances), the same way.
- **Streaks and motion glows** (S–M): the last detail steps on the CPU. Streaks sum
  their turned grid in f64 (no f64 in WGSL): sums in f32 from fixed points of the grid
  (blocks), or a direct box sum per pixel, would do, a level off.
- **Demosaic** (L): RCD and Markesteijn keep upstream's index arithmetic, and the base
  feeds every cache; least gain per work while bases are binned for the screen. Last.
- ~~With spatial stages at tens of ms, spatial sliders can render at full size while
  dragged instead of drafts~~ done 2026-12-18 for detail steps: when the geometry is
  cached and the GPU takes every detail step left (`is_detail_offloadable`), a drag renders
  full size, its steps and then its point pass on the GPU (a glow drag: 9 → 23 frames a
  second, at 1196 px instead of 854). The CPU's part at 100 % cut 2026-12-18
  ([PERFORMANCE.md](PERFORMANCE.md#the-cpu-around-the-gpus-steps-at-100--2026-12-18)): steps
  before the one dragged are kept, not run again (a glow drag 253 → 145 ms a frame), and
  tones' statistics are made over the view and their reach. Next (M–L): **each step over
  what the steps after it read**, not the whole padded region (6× the view at 100 % with
  a wide glow); then geometry drags (straighten: 230 ms a draft).

Still open: what a tagged `<img>` of still frames (PNG with a P3 profile) would give
Firefox meanwhile (decided against for now: encoding is slow).

**Bug, Firefox in P3** (reported 2026-12-20, S–M to find): switching speed edit between
Q (exposure) and W (contrast), keys only, nothing dragged, the image loses saturation on
W, more than it looks in sRGB. A P3 frame shown as sRGB looks just like that, so some
frame probably reaches the screen without the WebGL presenter's tag, or with the wrong
one. The recipe doesn't change until the mouse moves; what changes is the panel:
starting a gesture reveals filmic (`speedReveal`: unfolded, scrolled to, its slider
focused). Leads to check in Firefox on a P3 screen: whether the frame is rendered again
at all (`?timings`), its `space` against the canvas's `drawingBufferColorSpace`, and
whether Firefox composites the WebGL canvas untagged when the panel's layers change
(something over the image, scrolling, focus). `test:present` can't see it: Chromium keeps
bitmaps' space.

---

## M3 — Image quality modules

These ports read the Ansel sources directly (GPL-3.0, see Licensing). They need **golden-image
tests** first: small reference renders of a handful of RAWs, compared within a tolerance.

Done (details in the [archive](ROADMAP-ARCHIVE.md)):

- [3.1 Lens correction, auto-applied to new images](ROADMAP-ARCHIVE.md#31-lens-correction-auto-applied-to-new-images-l--done)
- [3.2 Colour primaries](ROADMAP-ARCHIVE.md#32-colour-primaries-ml--done)
- [3.3 Contrast equalizer](ROADMAP-ARCHIVE.md#33-contrast-equalizer-l--done)
- [3.4 Colour calibration](ROADMAP-ARCHIVE.md#34-colour-calibration-m--done)
- [3.5 Raw denoise (AI)](ROADMAP-ARCHIVE.md#35-raw-denoise-ai-xl--done)
- [3.6 Lens correction via lensfun](ROADMAP-ARCHIVE.md#36-lens-correction-via-lensfun-l--done)
- [3.7 Diffuse and sharpen](ROADMAP-ARCHIVE.md#37-diffuse-and-sharpen-l--done)
- [3.8 Perspective correction and vertical alignment](ROADMAP-ARCHIVE.md#38-perspective-correction-and-vertical-alignment-l--done)
- [3.9 Better demosaicing at full resolution](ROADMAP-ARCHIVE.md#39-better-demosaicing-at-full-resolution-ml--done)
- [3.11 Exposure from the camera's, the push hidden](ROADMAP-ARCHIVE.md#311-exposure-from-the-cameras-the-push-hidden-l--done)
- [3.12 Raw denoise kept with the photo](ROADMAP-ARCHIVE.md#312-raw-denoise-kept-with-the-photo-l--done)

### 3.10 More embedded lens data (M)

What 3.1 and 3.6 left: DNG opcodes (`WarpRectilinear`, `FixVignetteRadial`), then
Fujifilm, Olympus/OM and Panasonic embedded data (darktable's `lens.cc` reads them).
Each is another `LensSource` filling the same knot tables. Also worth having: the
focus distance from makers' notes, for lensfun's vignetting.

---

## M4 — Creative control

Done (details in the [archive](ROADMAP-ARCHIVE.md)):

- [4.1 Multiple instances of a module](ROADMAP-ARCHIVE.md#41-multiple-instances-of-a-module-sm--done)
- [4.3 Shapes: one format for masks and retouch](ROADMAP-ARCHIVE.md#43-shapes-one-format-for-masks-and-retouch-m--done)
- [4.4 Retouch: spot removal](ROADMAP-ARCHIVE.md#44-retouch-spot-removal-l--done).
  Not done yet: wavelet scales, automatic source search (a new spot's source goes beside
  it), the "visualise spots" view, and copying spots to other photos.
- [4.5 Masks](ROADMAP-ARCHIVE.md#45-masks-xl--done).
  Picking a range from the image (the eyedropper) done 2026-12-01, with colour
  calibration's light from a neutral area through the same tool (`PickOverlay`,
  `Developer::module_input_in`): a click or a rectangle, Shift widens the range. The same
  tool could pick a tone curve or tone equalizer node (4.6, 4.10), the frame's colour
  (4.9), or an exposure that brings an area to a lightness (Ansel's spot exposure).
  Not done yet: raster masks (painted bitmaps, AI segmentation), and mask presets on
  their own. Agents draw masks through
  MCP (8.17 phase 3).
- [4.6 Tone curve](ROADMAP-ARCHIVE.md#46-tone-curve-m--done).
  Not done: a histogram before the instance has been created (the wand creates it),
  picking a node from the image, and a local (edge-preserving) variant like the tone
  equalizer's (see 4.10).
- [4.7 Colour balance RGB](ROADMAP-ARCHIVE.md#47-colour-balance-rgb-l--done)
- [4.8 3D LUT](ROADMAP-ARCHIVE.md#48-3d-lut-m--done).
  Later: log-input `.cube` files (S-Log3, LogC…).
- [4.9 Frame](ROADMAP-ARCHIVE.md#49-frame-sm--done).
  Not done: picking the colour from the image, and per-photo frames (styles can't carry
  it). A "show frame" view while developing could come with editor layout options, next
  to the Ctrl/⌘+B assessment mode, if it turns out to be wanted.
- [4.10 Tone equalizer](ROADMAP-ARCHIVE.md#410-tone-equalizer-l--done).
  Not done: Ansel's quantization, iterations, averaged (geometric mean) filters and mask
  contrast compensation (the node range and the wand do its job); picking a node from
  the image.
- [4.11 Blend modes](ROADMAP-ARCHIVE.md#411-blend-modes-m--done).
  Not done: a swap of input and output (Ansel's "reverse"), hue/colour modes keeping
  lightness, and linear/vivid/pin light.
- [4.12 Glow: bloom and halation](ROADMAP-ARCHIVE.md#412-glow-bloom-and-halation-m--done).
  Later: other kernel shapes (starbursts), energy conservation (take the light that glows
  away from its source).
- [4.13 Mask UI redesign](ROADMAP-ARCHIVE.md#413-mask-ui-redesign-ml--done).
  Not done: which controls are shown by default and which behind an "advanced"
  disclosure (drawn shapes and a luminance range cover most uses), how the overlay modes
  (one range alone, what a range measures) are reached, and mask presets.
- [4.14 Multiple exposure](ROADMAP-ARCHIVE.md#414-multiple-exposure-m--done).
  Balance, a soft transition for lighten and darken, and quarter turns and a mirror of the
  other photo done 2026-12-04 (#5). Later, if wanted: more than two photos (more instances,
  or a list), alignment (offset, scale, any angle), the other photo's own white balance or recipe, raw denoise on it too
  (today only this photo is denoised), and re-rendering the photos that blend one in
  when it's deleted for good or comes back.
- [4.15 Raster masks: another module's mask as a shape](ROADMAP-ARCHIVE.md#415-raster-masks-another-modules-mask-as-a-shape-m--done).
  Later, if wanted: bitmap masks (painted, or AI segmentation).
- [4.16 A photo picker for multiple exposure](ROADMAP-ARCHIVE.md#416-a-photo-picker-for-multiple-exposure-sm--done)
- [4.17 A mask on multiple exposure](ROADMAP-ARCHIVE.md#417-a-mask-on-multiple-exposure-m--done).
  Later, if wanted: its mask as a raster source for later masks (it would have to be
  resampled through the geometry).
- [4.18 Source masks for glow and diffuse](ROADMAP-ARCHIVE.md#418-source-masks-for-glow-and-diffuse-sm--done).
  Later, if wanted: the same for the contrast equalizer (it works on log luminance, where
  a masked-out source has no meaning as it is).
- [4.19 Film grain](ROADMAP-ARCHIVE.md#419-film-grain-l--done). Later, if wanted:
  grain that follows the exposure (real film's is coarser in the shadows of a negative;
  Ansel's model, homogeneous, isn't), and a smaller tile while a grain slider is dragged
  (each step simulates again: 70–170 ms natively).
- [4.22 Mask overhaul: one list of parts, combined](ROADMAP-ARCHIVE.md#422-mask-overhaul-one-list-of-parts-combined-lxl--done).
  Not done: a feather per part (one for the whole mask), groups of parts (the list is
  flat), dragging parts to reorder them (arrows in each part's menu), and a range or the
  depth measured whole on the GPU when ranges combine otherwise than by intersection
  (they're measured on the CPU then).

### 4.20 Film color (L) — mostly done

> **Built** 2026-12-11 (on `main`; the `film-color` branch is merged and gone). First built as a module of its own
> (log-space crosstalk, a tint and saturation per range, luminance kept); dropped because
> it overlapped colour balance (its tints and saturation) and the mixers (its crosstalk).
> What was new went into them instead: **log mixing** (`logMix`, `ops/log_mix.rs`, the
> default for new recipes and untouched mixers) on colour calibration's mixer and each of colour balance's range mixers, a **strength**
> for colour balance (0–200 %, in ratios) and for calibration's mixer, and eight **film
> looks** as colour balance presets (`FILM_LOOKS`: Portrait 400 after Portra 400,
> Tungsten 800 after CineStill 800T, Cross-processed, Purple foliage after LomoChrome
> Purple, Redscale…), tuned on a contact sheet (`examples/film_looks.rs`).

Colour as film renders it, contrast left alone, scene-referred. It replaces the built-in
LUTs' film looks, which carry their stocks' contrast and so double filmic's. Open:

- Tune the looks on more photos (skin, foliage, skies) and decide which to ship.
- Done: the five built-in LUTs have tone-free versions (colour only, their tone curves
  taken out by `examples/lut_tone_free.rs`); the first ones are retired as "… (with
  contrast)", kept for the recipes that use them. LUTs also have a strength.
- Hue shifts by hue (film's own twists, beyond what crosstalk gives): colour primaries
  may already cover it, more so with 4.21's control colours anywhere on the circle.

### 4.21 Colour primaries: any control colours, and hue contrast (L) — done

> **Done** 2026-12-11. The control colours are a list (`colors`, `ControlColor`: a
> position on the hue circle and its edit, up to `MAX_CONTROL_COLORS` = 12), Ansel's six
> by default; recipes naming the six read as them (`ColorPrimariesJson` ↔
> `readControlColors`). Each sits on the gamut's edge at its angle, edges joining ring
> neighbours (`ops/primaries.rs`: `ring`, 128-bit anchor masks, positions in
> `WeightsKey`). The panel adds one in the widest gap (+), picks one from the image (the
> pipette, `PickTool` `controlColor`), moves (Position) and removes any; a built-in
> preset sets 8 colours (orange and purple added). A picked colour keeps its area in
> sensor coordinates and the module's auto-tune places it again at the hue read there
> (`Developer::color_positions`; A, the render and zoom workers and agents' `auto_tune`
> too); moving it by hand forgets the area. Every control colour has a hue contrast
> (`contrast`, up to 200 %: a hue warp, `HueWarp`, outside the field so its smoothing
> doesn't dilute it; at 100 % the hue halfway to a neighbour lands on it) and a split
> (`split`: the push moved from halfway to right beside the colour). Presets and styles
> keep places, not areas. With Ansel's six and no contrast, golden images are unchanged.

Primaries moved six fixed colours: an orange was only reachable through red or yellow.
Decided 2026-12-11: extend the module rather than add a "selective colour" one, then make
every colour movable and removable. Open:

- Colours share `hueSmoothing`'s reach; a width per colour if it's wanted.
- The picked area isn't shown on the image. The spotlight knows the default six's
  sliders by their place in the list only.

### 4.2 Presets (M) — partly done

> **Partly done: module presets and styles** (`packages/pipeline/src/presets.ts`,
> `develop/presets.tsx`, `/api/presets`, migration `00005`). As built: presets and styles
> are applied on the client and give a plain recipe, so the pipeline never sees them. A
> module preset can hold part of a module: kinds with distinct parts declare
> `PRESET_GROUPS` (colour calibration: CAT / mixer / output; filmic: white and black
> exposure / look / display; primaries: colour edits / range and smoothing), the save dialog picks
> some, and applying sets only those, whole at the top level, so there's no merging inside
> a value. Kinds without groups are saved whole. No geometry presets (they belong to one
> image). Built-in presets live in code (`BUILTIN_PRESETS`); there are no built-in styles.
> Applying a preset switches the instance on; a preset or style is always its own history
> entry ("Filmic: preset High contrast", "Style: B&W"). Styles store full instances
> without ids. "Append" adds them as new instances, but single-instance kinds still
> replace theirs. Appending a style that has a first colour calibration adds its white
> balance a second time (exposure no longer: 3.11). Saving under an existing
> name replaces that preset (unique per user, kind and module kind). No `position`
> column: lists are sorted by name. Payloads carry `version` and are normalised on read,
> so a future recipe migration must cover them too. Without an account, only built-in
> presets show and the styles menu is hidden.

- **Module presets:** named parameters for one module kind ("Filmic — high contrast").
  Built-in plus per-user.
- **Styles:** a chosen subset of module instances from a recipe. Applying one either
  replaces instances of those kinds or appends new instances (user's choice).
- **Auto-apply rules** by camera, lens, ISO or format. This reuses the
  `default_recipe` hook from 1.1, and auto lens correction can simply be a built-in
  rule.
- Table: `presets(id, owner_id, name, kind: module|style, module_kind, payload jsonb,
auto_apply jsonb, position)`.
- A style that includes masked instances or retouch spots carries the shapes they
  reference (see 4.3). So does a module preset (`ModulePresetPayload.shapes`): applying
  either imports the shapes, renaming ids the recipe already uses. For 4.5, a preset
  should optionally include the instance's `mask` ("Include mask" when saving, off by
  default): parametric ranges and gradients travel well, drawn paths and strokes rarely.

### 4.23 Smart masks: subject, sky, depth (XL) — depth and sky done

> **Depth done** 2026-12-21, before 4.22 (a range of the mask, beside the others; a part
> of 4.22's list since). Model: Distill-Any-Depth
> Small (MIT, 25M parameters, ~99 MB in fp32 ONNX), at 770 px on the photo's short side,
> chosen after comparing it with Depth Anything 3 and the other Distill-Any-Depth sizes
> on quality, size and speed (about 2.5 s a photo on the VPS's CPU). It runs on the server (onnxruntime-node, as
> 8.16's embeddings: `apps/server/src/depth/`), on what the zoom worker renders of the
> photo upright with the default recipe (`Developer::depth_input`); the map is a property
> of the capture, in the sensor frame (`depth.rs`: 10 bits normalised between the 1st
> and 99th percentiles, far = 1, left-predicted and deflated: 200–460 KB), stored at
> `depth/<storage key>.rtdepth` and estimated once, when a recipe or a view first needs
> it (`photos/depth.ts`; `photos.depth_version`, `DEPTH_VERSION`, `DEPTH_MODEL`). The
> mask's `depth` range is spatial: in the drawn part's raster (`ops/mask.rs`, keyed by
> the map's fingerprint), multiplying the shapes, or alone; never on multiple exposure.
> Every renderer loads the map when its recipe uses depth (`usesDepth`): the developer,
> library previews and exports (`setDepthSource`, `/api/versions/:id/depth`), the
> server's render, zoom and export workers (`RenderSource.depth`). The mask editor shows
> the map in its colours or where the range applies (CPU-painted: the GPU refuses depth
> views); agents set it with `set_mask` and see it with `view_photo`'s `show`. The
> developer has made it in the browser since 2026-12-26 (step 2 of the plan below). Not
> done: refining the map to the image's edges beyond the edge-aware feather, picking a
> range from the image.

Masks made by neural nets, as parts of 4.22's list: the subject (a person, an animal),
the sky, depth (near to far, a range of it), later people's parts (skin, hair, eyes)
and objects. Each designed on its own, with its model chosen for a licence we can ship
and a size the browser can run. Open: where segmentation runs (the browser in wasm or
WebGPU, as raw denoise's nets; the server's render worker, as 8.16's embeddings), and
where its output is kept: a mask is a property of the capture (like 8.9's focus map and
8.16's subjects, measured once per photo in the sensor frame), so it's stored in the
object store beside the photo rather than computed and thrown away, at a resolution to
choose (a few hundred KB at most?), refined to the image's edges when applied (the
feathering's guided filter). The masks' pipeline needs a raster part in the sensor frame,
resampled through the geometry (4.15's raster parts are in the output frame). 8.16's
subject detection shares the models, and agents could pick a smart mask as a part.

**Plan for subject and sky** (decided 2026-12-26), browser first:

- Nets run in the browser with onnxruntime-web (WebGPU, wasm fallback), not shaders of
  our own as raw denoise's: a map is made once and stored, so a GPU a level off doesn't
  matter, and porting each architecture by hand would cost too much. The browser uploads
  the map it made (as the kept denoise); the server runs the same ONNX file with
  onnxruntime-node for what no browser makes first (an agent's `set_mask`, a render that
  needs it). The first map made is stored. Depth goes the same way, so `/develop` and
  photos opened in the browser get it without the server's CPU.
- Steps: (1) ~~**model test**~~ (S–M), done 2026-12-26 (below): `skyseg`'s U²-Net for
  the sky, BiRefNet lite for the subject;
  (2) ~~**the browser runner**~~ (M), done 2026-12-26 (below): a worker running
  onnxruntime-web, models fetched once and cached, maps uploaded; depth through it first;
  (3) ~~**sky**~~ (M–L), done 2026-12-30 (below): a
  map like depth's (soft alpha in the sensor frame), a `sky` part with a range to grow
  or shrink it in both languages, the editor, MCP, the server's fallback, `check-image`,
  deletion with the photo and the account; (4) **subject** (M), the same with its
  model; (5) later, a click to select an object (SAM 2.1 Tiny, Apache-2.0) and people's
  parts. Inside, depth, sky and subject become one kind of photo map; depth's JSON stays.
- Not shippable: BRIA's RMBG 1.4 and 2.0 (non-commercial); SegFormer, whose ImageNet
  weights are NVIDIA's (so `Realcat/skywater_seg`, though tagged MIT, is fine-tuned from
  them); DINOv3's EoMT models (Meta's own licence).

> **Model test** 2026-12-26 (throwaway scripts, not kept): 60 photos (40 of the local
> library by tag, 11 with skies, the landing page's 9 samples), each candidate's soft mask
> over them, side by side; CPU times with onnxruntime at 4 threads on an M-series Mac
> (the VPS is ~1.2× slower: depth takes 2.1 s here, ~2.5 s there); browser times with
> onnxruntime-web 1.31 in Chromium on Metal. Licences checked upstream (GitHub, model
> repositories).
>
> |         | Model                                   | Licence    | File                | CPU    | WebGPU          | Verdict                                       |
> | ------- | --------------------------------------- | ---------- | ------------------- | ------ | --------------- | --------------------------------------------- |
> | Sky     | U²-Net, xiongzhu666's `skyseg` (320 px) | MIT        | 176 MB, 88 MB fp16  | 0.36 s | 57 ms (46 fp16) | **chosen**                                    |
> | Sky     | its small model (384 px, ncnn only)     | MIT        | 2.3 MB              | 0.07 s | —               | mist read as sky                              |
> | Sky     | SegFormer B2 `skywater_seg` (384 px)    | NVIDIA's   | 99 MB               | 0.11 s | —               | blurry; a lit tree read as sky                |
> | Sky     | EoMT small, COCO panoptic (640 px)      | MIT        | 96 MB               | 0.25 s | —               | blobs at tree edges (masks at 160 px)         |
> | Subject | BiRefNet lite (1024 px)                 | MIT        | 224 MB, 115 MB fp16 | 3.6 s  | not yet (below) | **chosen**                                    |
> | Subject | BEN2 base                               | MIT        | 223 MB              | 5.8 s  | —               | half a landscape selected, at random          |
> | Subject | IS-Net general use                      | Apache-2.0 | 176 MB              | 0.9 s  | —               | holes in objects (ornaments)                  |
> | Subject | EoMT small, its people and animals      | MIT        | 96 MB               | 0.25 s | —               | classes only (no car, balloon); passers-by in |
>
> - **Sky:** the U²-Net follows skylines, mist over mountains, branches and nets best, and
>   stays empty without sky (its output is a probability: don't min-max it per photo as
>   its demo script does). Through onnxruntime-web on WebGPU it gives the CPU's output to
>   2e-6; in fp16 (`onnxconverter-common`, inputs and outputs kept fp32) 0.0014 on the
>   CPU, 0.047 at worst on WebGPU, at half the download. wasm (no WebGPU) takes 0.7 s.
> - **Subject:** BiRefNet lite finds what a photo is of, people or not (a car, a balloon,
>   an ornament, a leaf), with clean edges; it keeps a reflection with the child (fair).
>   In the browser, the onnx-community export fails: its patch splitting is 66 `Split`s of
>   up to 32 outputs and `Concat`s of up to 1024 inputs (past WebGPU's 10 storage buffers
>   a shader on Metal: rewriting them as trees of 8 gives the same bytes but then runs out
>   of wasm memory, as do the CPU fallback's kernels at 1024 px). So it's exported
>   again from PyTorch (after step 2), as `export-depth-model.py` did depth, with patches as reshapes
>   (and checks what else falls back to wasm). On the server, ~4.4 s on the VPS.
> - **Later:** EoMT small is a cheap "people and animals" part (0.25 s, every class of
>   COCO's 133, instances apart: a person picked by a click without SAM). Another photo
>   editor, Gamut, ships the same pair for sky and subject (its `GamutPhoto/gamut-models`).

> **Browser runner** 2026-12-26 (step 2): `apps/web/src/develop/nets/`. One worker
> (`net.worker.ts`, stopped after a minute idle) runs onnxruntime-web 1.31 on WebGPU,
> with a device asking for the adapter's limits (and `shader-f16`), one session per
> model; models come from the server (`/api/net-models/:id`, the files it runs itself:
> pinned there) into the Cache API (`modelFiles.ts`, shared with raw denoise). The
> pipeline worker gives the net its input and encodes its answer (`depthInput`,
> `depthMap`), the backend between them (`estimateDepth`, which gives up if another photo
> opens meanwhile). Depth goes through it in the library's developer and the public
> `/develop` (kept per file there, in memory); shares, agents, renders and browsers
> without WebGPU keep the server's. The browser claims the photo when it asks
> (`estimate=browser`): what needs the map on the server meanwhile (autosave's render, a
> preview) waits for its upload for up to 90 s, then estimates itself; the first map
> stored wins, and the upload answers it. Measured on an M-series Mac's GPU: 1.2 s a
> photo, the session's creation included (onnxruntime-web's wasm takes 15 s on one
> thread: the app isn't cross-origin isolated, so no threads, and no wasm fallback for
> now); the claim to the stored map 1.7 s with the model cached. The net's nearness is
> within 0.001 % of its range of the CPU's, the maps a level apart at most, on Metal
> and SwiftShader alike (`perf/nets.check.ts`, in CI on a crop of the input: the whole
> takes three minutes on SwiftShader). BiRefNet still fails there (above): next is its
> re-export, before the sky's and the subject's parts.

> **Sky done** 2026-12-30 (step 3). Depth and sky are one kind of photo map now
> (`maps.rs`: `MapKind`, `PhotoMap`, each kind with its magic, model and version; depth's
> files, fingerprints and JSON unchanged), and so are their routes, claims, storage and
> renderers' sources (`photos/maps.ts`, `maps/`, `api/maps.ts`, `setMapSource`,
> `RenderSource.maps`). The sky's map is `skyseg`'s U²-Net (fp32, from Hugging Face as
> published, pinned by revision and hash: `fetch-sky-models.sh`) on the upright photo
> stretched to 320×320, its probability kept as is (`sky.rs`: 10 bits, `RTSKYMP1`,
> `sky/<storage key>.rtsky`, `photos.sky_version`). The mask's `sky` part is a range of it
> (`[0.3, 0.6, 1, 1]` at first: the sky, its soft edges fading), placed like depth's,
> with its view in the map's colours (dark brown to sky blue); agents get it in
> `set_mask` and `view_photo`'s `show`. In the browser on an M-series Mac's GPU: 1.1 s
> with the session's creation, 1.0 s from the part's click to the map stored; the CPU's
> answer to a level, on Metal and on SwiftShader (28 s there for the whole input, so CI
> runs it whole). Not done: fp16 (half the download, 0.047 off at worst on WebGPU), the
> server's time on the VPS (0.4 s on a Mac's CPU).

---

## M5 — Compare (M–L) — developer done

> **Developer done** 2026-11-21 (`develop/compare.ts`, `CompareMenu.tsx`, the compare
> panes in `DeveloperView.tsx`; `npm run test:compare -w @rawtisserie/web`). Decisions:
> the developer first, the library later; the edited image is compared with an entry of
> its history (entry 0, the original, included: no separate "before") or with another
> version of the photo. As built: **Compare** in the toolbar (or Y) turns it on, its menu
> picks the layout and the target, and each history entry has a compare button. Two
> layouts, remembered: **split** (the default; the compared image left of a draggable
> divider, double-click to centre) and **side by side** (half the viewport each). The
> compared recipe takes the edited one's lens correction and geometry (`compareRecipe`,
> `FRAMING_KINDS`), so both frame the photo alike, and follows its committed framing, not
> its look. The zoom moves both (`useZoom`'s `mirror`), zoomed-in regions included; the
> clipping indicators show on both. Hidden while cropping or placing guides. The same
> `Developer` renders both: compare renders are flagged (`compare` in the render request)
> so that the colour picker and raw denoise keep following the edited image. Holding `\`
> still shows the original in place. Turned off by the Compare button (orange while on),
> Y, Esc (before Esc leaves the developer), or the compared history entry's button
> again (2026-11-22). In the assessment mode the divider crosses the whole pane, the
> white frame and the grey around it included (`splitClip`).
>
> Not done: own cache slots for the compared recipe (it shares the edited image's by
> size, so its spatial stages are rebuilt once after the compared image renders);
> recipes with different raw denoise settings swap the denoised photo in and out on each
> alternation; the shape and pin overlays aren't drawn over the compared side.

- **Library (later):** select 2–4 versions → a compare view in a grid, with synchronised zoom and
  pan. The two-up culling of a burst that 8.3 and 8.9 point to. For different photos (a
  burst), the reference crop rectangle applied in normalised coordinates. Library
  comparisons use live renders at screen size: server previews today, the render service
  with M6.

---

## M6 — Cloud processing for slow hardware (XL)

1. **Native multithreaded renderer.** Build the same Rust crate natively with rayon
   (row-parallel loops behind a `parallel` feature; wasm stays single-threaded for
   now). Expose it as a small Rust render service (axum) or a N-API addon. This alone
   speeds up server thumbnails and exports several times. First, `Developer` must be
   `Send` ([Code health](#cross-cutting), Cross-cutting).
2. **Interactive sessions.** The client opens a WebSocket per open version. The service
   decodes the original once and holds the `Developer` with all its caches. The client
   streams recipes (latest-wins, drafts while dragging); the server streams back
   viewport-sized frames as WebP or JPEG.
   - Target: under 100 ms per interaction (render 20–60 ms native multithreaded,
     encode ~5–10 ms, plus network).
   - Sessions are sticky to one worker (it holds the decoded image), use about
     0.5–1.5 GB each for 40–60 MP, and are evicted after a few idle minutes.
3. **Same UI.** A `RenderBackend` interface with two implementations: the local wasm
   worker (`LocalRenderBackend`) and remote. `DeveloperView` doesn't know which is
   in use.
4. **Choosing a backend.** Time the first render on the device; if it's slow, suggest
   cloud processing. Also a per-user setting: auto / local / cloud.
5. **Scope.** Library photos only, since their originals are already on the server. In
   the public developer, cloud processing would mean uploading the file, so it is off
   there unless the user explicitly opts in. Photos with local originals (7.8) upload
   the original into the session only; it is deleted when the session is evicted.
6. **Operations.** Concurrency limits, per-user quotas, a memory budget per worker, and
   metrics (render time, queue time, frame size).
   - Meter session time per user (open, active, evicted), so a paid add-on can have a
     fair-use allowance in hours and the quotas have something to count.
   - Capacity is set by peak concurrent sessions (evenings, weekends), not by total
     hours: memory per session decides how many fit on a worker. Record peak
     concurrency against the number of users allowed to use cloud processing.
   - Originals are read over the storage provider's internal network (free at OVH),
     so render workers should run in the same region as the object storage (7.1).

**Exports on the server, for admins — done** 2026-12-07 (a part of step 1, before the
native renderer). For exporting from a phone (to post on social networks) without
developing RAW files there. The export dialog (library and developer, one's own library)
has "Render on the server" in its header (an "i" tells what it changes), on by default on phones. An export is a job (`exports`,
`export_items`, `apps/server/src/exports/server.ts`) run one photo at a time on an export
worker thread with the wasm pipeline's `renderExport`, raw denoise included (single
threaded: minutes). Files are kept in the object store under `exports/` for 24 hours
(`SERVER_EXPORT_HOURS`), outside the quota; at most 50 photos an export
(`MAX_SERVER_EXPORT`) and 50 exports kept. The browser that started one follows it on every
page, across reloads (`ServerExportProgress`; other browsers and agents' exports aren't
shown), listing each photo: the one rendering has a bar, and each one made is fetched
at once and gets its own Save, or Share where the browser can share files (a phone's share
sheet; not Firefox on Android, which shares no files), working right on the tap while the
others still render. Share all / Save all once it's over. Agents
(admin tokens) get `export_photos` and `get_export`, which answer an address per file
that authorises by itself. Open: who else gets it (a plan's entitlement, 7.9) once the
native renderer makes it cheap; exports from a share; a ZIP for many files on a desktop.

Prerequisite worth doing early: introduce `RenderBackend` while the developer is still
small, even with only the local implementation.

> **Done** (`develop/renderBackend.ts`). As built: the interface covers `render`,
> `exportJpeg`, `autoTuneFilmic` and `dispose`. Loading stays on `LocalRenderBackend`
> (`load(bytes)`), since a remote backend would open a session by version id instead.

---

## M7 — Hosted service: storage, quotas, history size (L–XL overall)

What a hosted, multi-user instance needs to keep its per-user costs low and predictable.
Originals dominate storage (25–120 MB each; previews add ~0.7 MB per version), and
database storage costs far more per GB than object storage, so the history matters too.
Target hosting is OVH (object storage and managed Postgres), but everything goes through
the S3 API so the provider stays a configuration choice.

Done (details in the [archive](ROADMAP-ARCHIVE.md)):

- [7.1 Object storage backend](ROADMAP-ARCHIVE.md#71-object-storage-backend-m--done)
- [7.3 Backups and soft delete](ROADMAP-ARCHIVE.md#73-backups-and-soft-delete-sm--done)
- [7.5 Quotas and usage](ROADMAP-ARCHIVE.md#75-quotas-and-usage-m--done).
  Not done: the photo-count limit (7.8) and removing inactive free libraries.
- [7.11 AVIF renders](ROADMAP-ARCHIVE.md#711-avif-renders-sm--done).
  Not done: converting old renders in bulk (re-render them if storage matters).

### 7.2 Storage tiers for originals (M, after 7.1)

Most originals are opened in the weeks after import, then rarely. Keep new imports in
the standard class and move originals that haven't been opened for N days (60–90) to a
cheaper class (OVH Infrequent Access, or Active Archive if its reads are immediate).

- Add `photos.last_opened_at`, updated when the developer loads the original, on export,
  and on server renders.
- The cheaper classes bill a minimum duration (30–90 days) and every GB read. Don't
  move recent imports (rejects get deleted early), and avoid bulk reads (7.4, exports
  of a whole library).
- App-driven moves (copy, verify, delete) work everywhere; use the provider's lifecycle
  rules instead if they support transitions.

### 7.4 Lazy re-renders (S–M)

Breaking look changes set `render_status = 'pending'` on every version (migrations
`00002`, `00004`), so the server reads every original again. With 7.2 that becomes a
bill for each migration and a slow queue.

- Re-render recently opened versions right away; mark the others stale and re-render
  them when they're shown in the grid or opened (a priority queue: visible first).
- Update the note in `CLAUDE.md` about migrations when this lands.

### 7.6 Purge rejected photos: dropped (2026-12-06)

Not needed: filtering by rejected and deleting the selection already does it, and the
trash empties itself after 30 days. A second automatic deletion, for rejects, would
only confuse what gets deleted when.

### 7.7 History size (M)

Every `history_entries` row holds a full recipe (a few KB), and autosave adds many per
edited version. Measure first: track history size per user.

1. **Diffs.** Store each entry as a diff from the previous one, with a full snapshot
   every N entries. The API is unchanged: the server rebuilds full recipes on read, and
   `splice`/`goto` ops keep working.
2. **Cold history in object storage.** The history of versions not opened for months
   moves to object storage as gzipped JSON, keeping only the current recipe in the
   database. It's loaded back when the version is opened.
3. **Automatic compression.** Run "Compress history" (2.2: one entry per instance that
   differs from the original) on versions untouched for N months. It drops
   entries the user didn't choose to drop, so it's a user setting and the default
   needs a decision. Lossless steps 1–2 come first.

### 7.8 Local originals (L)

Shares its schema with 8.25 (the desktop app's originals in folders it reads): a photo whose
original the store doesn't hold, under a root.

A library whose originals stay on the user's disk or NAS: the server keeps previews,
recipes, history and metadata (~0.7 MB per photo instead of the whole RAW). The browser
already decodes and renders RAWs (`LocalRenderBackend`), and `photos.sha256`
identifies files.

- **Schema:** `photos.storage_key` becomes nullable, plus a `storage` column
  (`'cloud' | 'local'`, a SQL `CHECK`), `relative_path`, and a `library_roots` table
  (one row per folder the user picked).
- **Import in the browser:** pick a folder (`showDirectoryPicker()`; the handle is kept
  in IndexedDB, and Chrome can keep the permission across visits). On a small worker
  pool: read, hash, `load()` for metadata, render the thumbnail and preview with the
  default recipe, then upload metadata, hash, path and JPEGs to a new endpoint. The
  original never leaves the device. Resumable, and it skips known hashes.
- **Developer:** reads the file through the folder handle instead of `fetchBytes`. If
  it's missing or changed (size and date), a "locate" flow rescans the folder, matching
  by name and size, then hash.
- **Renders:** the server queue skips local photos. The browser renders and uploads
  the preview after edits, and re-renders stale previews (7.4) in the background when
  the folder is connected.
- **Export** runs in the browser (`exportJpeg`). Other devices see the whole library;
  editing needs the files ("original not on this device" badge).
- **Moving:** "Upload originals" for a selection turns local photos into cloud ones;
  making a cloud photo local only deletes the cloud copy after checking the local
  file's hash.
- **Browsers:** Firefox and Safari have no directory handles, so they re-pick the folder
  each session (`<input webkitdirectory>` or drag and drop).

### 7.9 Plans and billing (M, after 7.5)

Plans are enforced in the app: storage quota, whether originals are stored (7.8),
cloud processing entitlement and its fair-use hours (M6). Payment through Stripe or a
merchant of record (which handles EU VAT), annual billing as the default. Prices and
plans themselves are decided outside this repo.

### 7.10 Self-hosted object storage (XL, later)

At a few hundred TB, S3-compatible storage run on dedicated storage servers (MinIO,
Ceph or Garage) can cost several times less per TB than managed object storage, at the
price of operating it (disk replacement, monitoring, on-call). Only once 7.1 makes the
backend a configuration choice and the volume justifies it.

### 7.12 An archive of originals, and disaster recovery (M overall) — steps 1–3 done

Proposed 2026-12-06; the plan is [DISASTER-RECOVERY.md](DISASTER-RECOVERY.md). The
originals (604 GB) and the database dumps were in one 1-AZ region (GRA), and the VPS
holds keys that can delete both. This is what was left of 7.3.

1. ~~On OVH: replicate `originals/` and `luts/` to a versioned archive bucket in
   `eu-west-par`, as Cold Archive, and the dumps to Paris too.~~ Done 2026-12-09, after
   test buckets (2026-12-07) showed replication, deletions and restores (a current
   version and one hidden by a delete marker) work; the test buckets are deleted. Dumps
   are gone within 30 days in both regions.
2. ~~The archive check~~: done 2026-12-09, running in production each night, with the
   read-only user `rawtisserie-archive-read`.
3. ~~Restore scripts~~: done 2026-12-09 (`deploy/backup/restore.sh`): originals from
   the archive (all, or those deleted since a time), a dump from Paris, re-rendering,
   and the quarterly drill. Tested against LocalStack, not yet on OVH: **the first drill
   on production** (`drill start`, `drill check` two days later) is still to run, and
   shows whether hidden versions restore through S3 there.
4. Later: a copy with another provider, for losing the OVH account. **S–M**

---

## M8 — Library workflow

Done (details in the [archive](ROADMAP-ARCHIVE.md)):

- [8.1 Apply a preset or style to a selection](ROADMAP-ARCHIVE.md#81-apply-a-preset-or-style-to-a-selection-sm--done)
- [8.2 Folder, recursive and SD card import, skipping known files](ROADMAP-ARCHIVE.md#82-folder-recursive-and-sd-card-import-skipping-known-files-m--done).
  Not done: remembering cards (the review's counts do that job), auto-import on card
  insertion (needs the desktop helper, see 7.8).
- [8.3 Fullscreen preview for culling](ROADMAP-ARCHIVE.md#83-fullscreen-preview-for-culling-m--done).
  Not done: two-up (M5), browser-side tiles for the public developer.
- [8.4 Export from the library: one photo or a selection](ROADMAP-ARCHIVE.md#84-export-from-the-library-one-photo-or-a-selection-ml--done).
  Not done: the grid has no context menu to add it to. Server-side exports: done for
  admins (2026-12-07, M6); for other users later. Later: AVIF/JPEG XL.
- [8.5 Export options](ROADMAP-ARCHIVE.md#85-export-options-m--done)
- [8.6 Copy and paste edits](ROADMAP-ARCHIVE.md#86-copy-and-paste-edits-sm--done)
- [8.7 Auto-tune when applying a preset or style](ROADMAP-ARCHIVE.md#87-auto-tune-when-applying-a-preset-or-style-m--done)
- [8.8 Append or apply per module in styles](ROADMAP-ARCHIVE.md#88-append-or-apply-per-module-in-styles-sm--done)
- [8.10 Sending to another instance](ROADMAP-ARCHIVE.md#810-sending-to-another-instance-m--done)
- [8.11 JPEG and other non-RAW images](ROADMAP-ARCHIVE.md#811-jpeg-and-other-non-raw-images-l--done).
  Grouping RAW + JPEG pairs: not planned for now (8.20).
- [8.12 Boolean tag filters and rating ranges](ROADMAP-ARCHIVE.md#812-boolean-tag-filters-and-rating-ranges-m--done)
- [8.13 Select everything the filters match](ROADMAP-ARCHIVE.md#813-select-everything-the-filters-match-m--done)
- [8.14 Collections](ROADMAP-ARCHIVE.md#814-collections-l--done).
  Not done: export folders named after collections (8.4's ZIP), drag and drop in the
  tree, splitting a collection at a photo (select from it and move them into a new one
  instead), and a photo's collection in its card or the loupe.
- [8.17 MCP server: the library for agents](ROADMAP-ARCHIVE.md#817-mcp-server-the-library-for-agents-l--done).
  Not done: brushes, detected subjects and faces as shapes (with 8.16). Exports: done for
  admins (`export_photos`, 2026-12-07, M6).
- [8.21 Imports through the MCP server](ROADMAP-ARCHIVE.md#821-imports-through-the-mcp-server-ml--done).
  Not done: sidecars (`.xmp`) read on the server (`fileTags.ts`, `importedEdits.ts` run in
  the browser; agents give tags, rating and label as arguments), and the review's
  collections by capture time (agents give a collection per file).

### 8.9 Focus areas (M–L, before 1.0) — 1.0 part done

> **Built** 2026-11-25, measure and overlay redone 2026-11-26. The measure
> (`crates/pipeline/src/focus.rs` and `focus/edges.rs`, wasm `focusMap`, mirrored in
> `packages/pipeline/src/focus.ts`) finds the edges and how wide each is blurred, in
> sensor pixels, from the ratio of two Gaussian-derivative gradients (Zhuo & Sim 2011):
> it doesn't depend on contrast, so faint eyelashes count, and the scale is absolute.
> Read from the green photosites binned 2 × 2, square-rooted, in strips; the noise's
> share of each gradient is measured on the photo by brightness (raw noise isn't white:
> the green-pair estimate of the first try let grain read as sharp detail). Kept for
> edges blurred less than 5 px, the sharpest per cell of 4 sensor pixels, deflated
> (100–300 kB as JSON for 24–42 MP RAWs). Images above 4000 px (camera JPEGs) are
> halved first, like a RAW's binning: measured whole, a 42 MP JPEG took 3.5 s (most of a
> render on the server) and 750 kB, and JPEG speckle read as sharp edges. 0.3–0.9 s natively, 1.4 s in wasm for 42 MP.
> Stored per photo in the object store (`focus/<storage key>.json`, the measure in
> `photos.focus_version`; first in a `photos.focus` column, which made the database
> 18 GB in two days, so migration 00031 moved them out): measured by the render
> worker, or for older photos by the zoom worker the first time the loupe asks (nothing
> re-renders). The zoom route sends it with the version's `SensorMapping`
> (`ZoomInfo.focus`); `focusView` places it on the frame in the browser. Loupe and
> developer: F draws each edge in green, more opaque the sharper it is (cubic falloff,
> `focusOverlay.ts`), toggles in the loupe's bar and the status bar. The first try's
> focus area (a box around the sharpest cells, Z zooming there, detail presets'
> previews cropped there) was dropped: the sharpest region is often not the subject
> (textured ground, foliage). It waits for 8.16's subject detection. Known limits:
> out-of-focus highlights' rims read as sharp edges; very high ISO still lets some
> grain through; the overlay is fine at fit but blocky at 100 %. A colour scale, zones
> (cells coloured by blur) and one-colour peaking were tried first; the opacity scale
> read best. Not done: the AF point from maker notes, the grid's indicator and
> sorting by sharpness, the crop hint and export check.

Show where a photo is in focus, to tell at a glance whether the focus landed where it
should (the eye, not the ear), and reuse that knowledge where a view has to pick a part
of the image.

- **What it is:** a property of the capture, not of the recipe: computed once per photo
  (on import, by the render worker that already has the RAW decoded) and stored with
  the photo (`photos`), like the EXIF. Two sources:
  - _Where the camera focused:_ the AF point or area from the maker notes, when there
    is one (Sony's `FocusLocation`, Canon's AF info, Fujifilm's focus pixel…).
  - _What is sharp:_ a sharpness map measured on the demosaiced base (local high-frequency
    energy of the luminance, e.g. the contrast equalizer's finest bands, normalised by
    local contrast so flat sharp areas don't read as blurry). Stored coarse (a grid of a
    few dozen cells per side), plus the sharpest region's box.
- **Culling (most important):** in the loupe, a toggle (key to pick) overlaying the
  sharp areas (focus-peaking style: tinted edges or a heat map) and the AF point; zoom
  to 100 % on the focus area rather than the centre or the pointer.
- **Grid:** possibly a small indicator, and later filtering or sorting by sharpness
  (find the missed shots of a burst; pairs with M5's two-up compare).
- **Developer:** the same overlay among the status bar's view toggles.
- **Reuse:**
  - _Preset and style previews:_ spatial modules (diffuse or sharpen, contrast
    equalizer, denoise, glow) barely change the fitted image. Their previews would show
    a 100 % crop of the focus area instead, where the difference is visible and
    matters.
  - Default zoom target in the developer and the loupe.
  - Later: a crop or framing hint, and a sharpness check before export.
- **Open questions:** the sharpness measure (cheap, and robust to noise at high ISO and
  to motion blur vs. defocus), whether the maker-notes AF point is worth it beyond Sony
  first, and the overlay's look.

### 8.15 Import darktable and Ansel edits (L) — partly done

> **Phase 1 done** 2026-11-19 (`packages/pipeline/src/importedEdits.ts`, `darktable/`;
> migrations 00028–00029; web `fileTags.ts`, `ImportReview.tsx`, `develop/ImportNotice.tsx`).
> The import review reads the edits in a photo's sidecar (`NAME.ARW.xmp`, xmp_version
> 2+) and darktable's duplicates (`NAME_01.ARW.xmp`…, more versions); a checkbox imports
> them. The sidecar's text is kept with the version (`versions.imported_edits`, travels
> with transfers) and the render worker (or the developer, opened first) makes the
> history entry "Imported from darktable/Ansel" after the starting one
> (`startingHistory`). The developer warns while that entry is current, with a report of
> each module (came through, approximated, waiting for a file, left out, done our own
> way). Parameters are C structs (`darktable/struct.ts`, layouts from darktable 5.6.2 and
> Ansel's master); which application wrote a history is told by the modules and
> versions only one has.
>
> Translated: exposure; colour calibration and white balance (their D50-relative
> illuminants adapted to our D65; a white balance other than the camera reference
> folded in, from the camera's multipliers and matrix now in the metadata); filmic rgb
> (parameter for parameter); sigmoid and AgX (their curve fitted onto filmic, within
> 0.1–1 % on the user's files, with an exposure where it moves middle grey); colour
> balance rgb (master tab; 4 ways as split-toning mixers; contrast as a tone curve);
> lens correction (our choice of data, their strengths); orientation, rotate and
> perspective, and crop (fitted: their chain against ours, crop proportions kept);
> LUT 3D (by name and path until the user adds a LUT of that name); Ansel's colour
> primaries and split-toning rgb. Uniform opacity becomes the mask's; a masked
> instance comes switched off. Against darktable's/Ansel's own renders of 13 of the
> user's photos (`darktable-cli`, `ansel-cli`): mean ΔE2000 1.2–6.4 for 10, 8–10 for
> the rest; ~60 ms per import.

> **Phase 2 in progress** 2026-11-20: tone equalizer (our Tones preserving detail, nodes
> where their mask spans −8 … 0 EV), diffuse or sharpen (parameter for parameter),
> darktable's rgb primaries (its 3×3 matrix as a colour calibration mix), and masks:
> parametric ranges (grey, R/G/B, and Jz/Cz/hz through sampled JzAzBz ↔ u′v′ tables),
> drawn circles, ellipses, gradients and paths from `masks_history` with their group's
> operations, feathering, blend modes with their fulcrum; contrast equalizer (its curves
> at our nodes); retouch (spots from its forms: clone, heal, blur, fill, with brush
> strokes). On 19 of the user's photos the mean ΔE2000 against darktable's/Ansel's
> renders is 5.4 (5.74 before masks); on ~100 sidecars, 768 module entries come
> through (553 after phase 1) and 183 are left out (396); imports take ≤ 0.1 s.

Best effort, never the same pixels: our pipeline differs (demosaic, highlight
reconstruction, profiles). darktable's colour equalizer comes through as our colour
primaries (its curves read at our six control colours). Raster masks come through as
4.15's raster shapes (2026-11-20). Still to do, by use in the
user's files: brushes in masks; denoise as raw denoise; Ansel's colour
equalizer (rings of curves, another module). rgb curve comes through as Tones (each
curve's gain in EV at our nodes, linked through its norm or per channel). Later: Lightroom (`crs:` XMP) and Capture One
(`.cos`) through the same report and warning.

### 8.16 Subject detection (L, after 1.0) — search by description built

> **Search by description built** 2026-12-12 (the spike's proposed first step). Each
> version's thumbnail is embedded by SigLIP 2 (`apps/server/src/embeddings/`: onnxruntime-node,
> no transformers.js) into `version_embeddings` (pgvector `halfvec(768)`; Postgres built
> with pgvector on its Alpine image, `deploy/db`), in the background beside the renders:
> just rendered first, then the library, most recent first; again on each new render or
> model. The library's one search box runs both: the text in its fields, or a description
> its embedding fits (`whereClause`, async since: it embeds the query, cached). A version
> matches when its score is `MARGIN` (0.045) above the query's median over the library:
> absolute scores don't separate (file names score like cats), standing out does (tuned on
> the local library: file names, names and gibberish match 0–5 photos). `tag:`, `file:`,
> `camera:`, `lens:`, `collection:` search one field. A `relevance` sort ("Best match", the
> default, newest first without a search): text matches, then by score. Agents get it
> through `q` unchanged. Not done: tag suggestions from neighbours and scene labels (the
> spike's next steps), the median per share rather than per library, any index (an exact
> scan per search: fine for thousands of photos per library, to measure at tens).
>
> **Spike** 2026-12-12, scene detection only (throwaway scripts, deleted once built on):
> transformers.js on onnxruntime-node, the local library's 746 photos from their 320 px
> thumbnails, against their tags. OpenAI CLIP B/32 (MIT), SigLIP B/16 and SigLIP 2 B/16
> (Apache-2.0; SigLIP 2 multilingual).
>
> - **Text search is the strong part.** SigLIP and SigLIP 2 rank 13 of the 14
>   gingerbread-house photos in their top 14, in English and in French (CLIP 10, and 6 in
>   French); "street photography" 17 of 37 in the top 37 (CLIP 5). SigLIP 2 is the pick:
>   as good as SigLIP, and multilingual.
> - **A fixed set of scene labels is weak on a family library.** One label per photo
>   gives "child" to 600 of 746. Scored on their own (SigLIP's sigmoid: its scale and bias
>   are read from Google's weights, the ONNX exports drop them), the probabilities are far
>   below any single threshold; against tags, AUC 0.8–0.9 for street, parks and food, 0.65
>   for people (most untagged photos have children too). Labels would need a threshold
>   each, tuned on photos.
> - **Tags suggested by the nearest photos** (10 neighbours, shot more than 30 min apart):
>   the top suggestion is one of the photo's tags 75 % of the time, against 50 % for
>   always suggesting the most frequent tag; within a shoot it's near certain. Telling
>   people apart needs faces.
> - **Small subjects are lost**: a teddy bear on a backpack (`Teddies`) isn't found at
>   224 px. Detection or crops would find it.
> - **Cost.** SigLIP 2's image encoder is 355 MB (fp32): 60 ms a photo on an M3 Max with
>   every thread, 340 ms on one. Dynamic int8 is 2.5× faster but moves the embeddings too
>   far (median cosine to fp32 0.76): not usable as is. Its text encoder is 1.1 GB in
>   fp32 (a 256k-token vocabulary), 550 MB in fp16 with identical results, 20 ms a query.
>   An embedding is 768 floats (3 kB, half in fp16). On the production VPS (6 Haswell
>   vCPUs, 11 GB; 2026-12-12): 590 ms a photo on one thread, 190 ms on six,
>   150 ms in batches of 8; int8 no faster there (no VNNI); a query 60 ms in fp32, 70–130
>   ms in fp16. About 0.9 GB resident for the image encoder, 1.6 GB with the fp32 text
>   one: a whole library at one thread is ~10 minutes per 1,000 photos.
>
> Proposed first step: a SigLIP 2 embedding per photo (render worker, versioned like the
> focus map), searched by description from the library's search and an MCP filter; then
> tag suggestions from neighbours; scene labels last, if still wanted, with a threshold
> per label.

Find faces, eyes and the main subject (a person, an animal, a vehicle) in a photo, as a
property of the capture like 8.9's sharpness map: measured once per photo, in the
sensor frame.

- **Why:** a sharpness map alone can't say where the focus _should_ be, and the sharpest
  region it picks is often not the subject (a textured foreground, foliage). 8.9's focus
  area (the box, zooming to it, the presets' 100 % crops) was dropped on 2026-11-26 until
  this exists: the eye or the subject is the region to check, and the map says whether
  it's sharp there.
- **Uses:** the loupe and the developer zoom to the eye; culling flags a burst's shots
  whose subject isn't sharp; masks could later start from a subject or a face (and
  agents could pick them as shapes: 8.17 phase 3).
- **Open questions:** the models (small enough to run in the render worker and in wasm,
  with a licence we can ship), and whether the maker notes' AF point and detected
  subject (Sony's eye AF) are enough on their own for some cameras.

### 8.18 Sharing between accounts (XL, after 1.0)

One feature for three uses: showing photos to family or clients, letting them take
photos into their own library, and photographers working on one project together.
Decided 2026-12-01.

- **A share** is a saved search of its owner's library and an audience with a role.
  Every share is a search: a collection is `collection=<id>`, a hand-picked set is a
  filter on version ids (a new filter, `PhotoFilters` and `whereClause`, which agents get
  too). The query is copied when the share is made (editing the saved search it came
  from never widens it) and follows tag renames like `filter_presets` (`followTagRename`).
  The audience is accounts of this instance, or links (an unguessable token, stored
  hashed, revocable, with an optional expiry; no account needed).
- **Roles:**
  - _view:_ see the photos as the owner's current recipes render them (live: what the
    search matches now), and open them in the developer.
  - _adopt:_ view, and "add to my library": a copy that is the adopter's from then on.
  - _edit:_ work on the owner's photos in place, no copy (collections only, see phase 3).
- **Read access follows a live search; write access needs a stable boundary.** On a
  share defined by `tag=Project X`, an editor changing tags would take photos out of it
  or pull others in. So edit is only on collections, whose subtree behaves like a
  folder; view and adopt take any search.
- **Per-viewer state** (a viewer's favourites, a client's picks, comments) is the share's
  (`share_marks`), never written to the owner's versions; the owner can filter on it
  ("photos Alice liked").
- **Data:** `shares` (owner, name, query, role, options: allow originals, …),
  `share_members` (share, user or link token hash, accepted_at, last_seen_at),
  `share_marks`. Shares, members and links get counts in `limits.ts` (`MAX_COUNT`);
  links are rate-limited per address like signed-out routes. "Share this selection"
  takes a `Target` (Ctrl+A turns into the search itself).

**Phase 1: share-scoped access, in the library as it is.** Infrastructure first, no
new gallery design. Done 2026-12-01: `shares`/`share_members` (migration 36), owners'
routes under `/api/shares`, the audience's under `/api/shared/:key` (`shares/routes.ts`,
all `notForAgents` for now), library reads through `Scope` (`photos/library.ts`),
`shares/scope.test.ts`, the web's `LibraryScope` and `LibraryAccess` (the library's own
page at `/shared/:key`, read-only; Settings › Sharing, its "See filters" changing a
share's filters from the library). Not in it: `share_marks` (per-viewer state), which no phase needed yet. A share
of photos picked by hand holds 5000 at most (`ShareFilters`); bigger ones are a collection
or a search. Library exports are offered to viewers when the share gives the originals
(2026-12-06: `sharedExportSource` reads recipes, LUTs and blended photos through the
share); phase 4's downloads are for those without. Since 2026-12-11 Share makes a link
at once (`ShareDialog`), a share of up to five photos is named after them and lists a link
to each one's developer, and Settings › Sharing shows a share per line. The info panel
lists the shares a photo is in (`GET /api/versions/:id/shares`, each share's query
matched against the version; owner only, not for agents yet), each opening its line in
Settings › Sharing (`?share=`).

- Library reads go through a **scope**, `{ owner, clause }`, instead of the signed-in
  user: one's own library is `{ me }`, a share is `{ its owner, its query }`, and the
  viewer's own filters go on top. `whereClause`, the sidebar's counts, the tag tree, the
  collection tree, renders, loupe tiles (`render/zoom.ts`) and originals resolve through
  it. The library opens in a share mode (filters and sidebar as they are, no editing
  actions, no import).
- Nothing outside the scope may leak: counts, tags and collections are computed within
  it. A test runs every library route against a scope with the share's rows left out.
  Location (GPS) is hidden from viewers; the rest of the metadata is shown.
- **The developer for viewers**, accounts and links alike: `/develop`'s mode, started
  from the owner's current recipe, nothing saved, exports run on the viewer's machine.
  It needs the original and what the recipe refers to: its LUTs (by id, through the
  share) and the originals of its multiple exposures (`PhotoRef`), which may not be in
  the share themselves. A share option, _allow originals_ (with it off, viewers see
  renders only).
- Trashed versions leave the share at once (the scope reads through `whereClause`).
- Every new route declares its agent exposure (`mcp/exposure.ts`); whether agents get
  shared libraries is decided per route there.

**Phase 2: adopt.** A transfer within the instance (`transfer/`'s receiving side, without
the network):

- The copy carries the version's history, culling, the photo's corrections, its tags and
  its collection (as a path, made in the adopter's tree if missing, `collectionAt`).
- It remembers its origin (`origin_instance` is this instance, `origin_version`,
  `origin_revision`), so the share shows what the viewer already has and what's new
  since they last looked (`last_seen_at`). The owner's later edits don't follow it (no
  subscription yet).
- It shows in the adopter's Recent imports, like a transfer (an `imports` row whose
  source is the share, `import_id` on the copies).
- **It counts in the adopter's quota** (`fits` checked first), though the file isn't
  copied: photos rows may share a `storage_key`, and the trash deletes an original only
  when no row has it any more (`trash.ts`). The owner trashing or deleting theirs never
  touches the copy.

**Phase 3: edit on collections (grants).** Collaborators see the shared collection in
their tree ("Shared with me › …") after accepting it, and their library reads their own
photos and the granted ones. The data stays the owner's: inside the collection, tags are
the owner's, LUTs resolve through the owner's `user_luts`, imports count in the owner's
quota. Every action (import, tags, curation, edits, sub-collections, moving out, the
trash) is possible, each as the owner grants it; deletion especially. Two people on one
version rely on `revision` and the developer's `follow`; versions could get an author.
(A library with members in place of `owner_id` everywhere was weighed: cleaner, but it
touches every table, route and the MCP server. Grants first.)

**Phase 4: a minimal gallery.** A display mode of view shares for people who don't
edit: the photos, no filters or sidebar, downloads as the developer exports them (or,
once exports run on the server (M6 step 1), high-resolution JPEGs).

**Phase 5: adopting into another instance.** The adopter opens a share hosted elsewhere
and gives their instance's address; the host sends them through that instance's OAuth
consent (`/oauth/authorize`) for a `transfer` token tied to that member, then pushes the
chosen versions over the existing protocol (`send.ts` → `receive.ts`, which checks
quota, counts and origins). A pull (the receiver holding a read token for the share)
suits subscriptions better, later.

**Later:** subscriptions (new photos of a share added to the adopter's library as they
arrive, the owner's edits following untouched copies, as transfers do); shares between
instances for viewing and editing; per-link activity for the owner.

### 8.19 Tag redirects (M) — done

> **Done** 2026-12-20 (`tag_redirects`, `photos/tags.ts`). A redirect takes a name and
> what's under it (`Lieux` → `Places`: `Lieux|Paris` arrives as `Places|Paris`), or drops
> it (a deletion that keeps the tag out); the longest that applies wins. Global, not per
> source. Renames, merges and deletions leave one when asked (`redirect`, on by default
> in the app: `KeepRedirect` in the tag editor and the delete confirmation; an argument
> of the agents' tools), and keep them final: those pointing at a renamed tag follow it,
> those from a name that becomes a real tag go, so they never chain. Listed, removed and
> made by hand from the Tags filter's header (`TagRedirects.tsx`), and by agents
> (`list_tag_redirects`, `set_tag_redirect`, `delete_tag_redirect`). Applied to uploads'
> tags when they're taken in (files' XMP, sidecars, agents' imports) and to transfers
> (8.24). Not done: redirects to several tags; tags typed in the app aren't redirected.

### 8.20 RAW + JPEG pairs, and per-photo changes in one step (M–L)

Asked in #7, after an agent merged 208 JPGs into their RAWs over MCP. Imported both,
a RAW and its camera JPEG are two photos (8.11). The `stem` filter, `photoId` in
results, `search_photos`' `compact` and `curate_photos`' unchanged count are done; left:

- **Per-photo changes in one call, targets by file name: done** (2026-12-06).
  `POST /api/versions/batch` (`apps/server/src/photos/curate.ts`) and agents'
  `curate_batch`: entries of `{ target, rating, flag, colorLabel, addTags, removeTags }`,
  in order, all or nothing, with a dry run answering each change before and after. A
  target is an id, or a file name (whole, or without its extension; case ignored) with a
  capture day or time when it repeats; a name meaning several versions answers their ids
  and stops the batch. Left out for now: conditional ratings (only if higher, only if
  unrated).
- **Merging pairs: done** (2026-12-04, with 8.21). `POST /api/versions/merge`
  (`apps/server/src/photos/merge.ts`) and agents' `merge_photos`: pairs given, or found
  for the images a target names (a RAW of the same camera captured within a second; among
  several, the one of the same name, a date prefix like `20240709_` ignored); unpaired
  sources answered with why (a RAW already, the name's counterpart from another year, not
  read yet) and left alone; a refused pair (not an image into a RAW, another camera or
  capture) stops the whole merge; dry run. Policy: tags together but `leaveTags` (each
  with those under it), the higher rating, the target's label, flag, title and
  description unless it has none, the target's photo into the source's collection, then
  the source trashed (`trashed_via`). A source's edits are reported, not carried. Not planned for now
  (2026-12-06, #7 closed): **the app's action** on a selection (the route is there: a menu
  item and the dry run in its confirm dialog) (S–M).
- **Grouping instead of merging: not planned for now** (2026-12-06, #7 closed): the JPEG
  kept as the RAW's companion (8.11's "later"), shown as one in the library. Merging may
  make it unnecessary. (L)

### 8.22 Originals for agents (M)

Agents can't download a photo's original: the originals routes are `notForAgents`, and a
tool's answer is no place for a RAW file. A `get_original` tool would answer an address
that authorises by itself (hashed like export and upload links, `link_hash`), for the
agent's `curl`, expiring after an hour: a table of links (counted in `MAX_COUNT`, swept,
deleted with the account), and through a share only when the share gives originals. Open:
the fast copy (10.4) as an option for agents that only look, and several originals at
once (a zip, or one link each).

### 8.23 Exports that don't run out of memory (L) — crash recovery done

A large photo with a heavy recipe (diffuse, raw denoise) can exhaust wasm's memory in an
export: the whole frame is rendered at once, every spatial stage holding planes of it.

- **Render in bands:** the export as strips of the frame, each a region render
  (`RenderSize::with_region`; `tests/regions.rs` already guarantees regions match the
  whole render), encoded as they come or assembled into the output buffer. The peak drops
  to a band's planes plus their margins, and each band's detail steps could go to the GPU
  through the detail jobs (`next_detail_job`, as the developer's renders), making exports
  with diffuse much faster too. Open: the band height (memory against the margins
  rendered again: diffuse's and the equalizer's `reach` are large), encoders that take
  rows (JPEG and PNG do; AVIF and TIFF?), and the whole-frame measures a region must
  share (`apply_in_frame`, auto-tunes measured first).
- **Recover from a crash (M) — done** 2026-12-19. When WebAssembly traps (out of
  memory, or a panic), the worker says so (`crashed`), and `LocalRenderBackend` starts
  another one and opens the photo again in it, as last opened (a blob copy of the file,
  the denoised photo once made); calls in flight fail with a `PipelineCrash`, the render
  loop renders its job again once, and the export says it ran out of memory. Library
  exports keep starting a fresh backend instead (`recover: false`). In a browser:
  `npm run test:crash -w @rawtisserie/web` (the worker traps on purpose, `crashNext`).

### 8.24 Instances that stay in step (XL, phased): phases 1 to 4 done

> **Phases 1 and 2 done** (2026-12-20). Phase 1 (`transfer/merge.ts`): a copy keeps what
> both sides last agreed on (`versions.origin_patch`; on the sending side
> `sent_versions.patch`, with its `revision`), and a version sent again merges field by
> field against it, tags as sets; a copy sent home carries `SentVersion.home` and updates
> its version (sibling copies too), with no protocol bump (an older receiver ignores it).
> Phase 2 (`transfer/settings.ts`, `PROTOCOL` 3): each transfer first sends what changed
> of presets and styles, LUTs, kept tags and shortcuts, redirects and saved searches
> (collections by path, tags redirected), remembered per connection in `sent_settings`
> by fingerprint, and removals of what's gone (`/api/transfer/removals`); copies of
> presets and searches sent back update their original (`home`). Redirects are applied
> as renames there (`applyRedirect`). `remote_instances.sync` says which kinds go
> (Settings, Edit…). An older receiver still gets "everything"'s presets and LUTs as
> before. Not done: export settings; a removed LUT's recipes keep it there, hidden, as here.
>
> **Phases 3 and 4 done** the same day. Pull (`transfer/pull.ts`, `PROTOCOL` 4): a `pull`
> token (alone or with `transfer`) reads the source's feed, versions past a cursor of
> `versions.change_seq` (a sequence bumped by triggers on what a version shares, its
> photo's fields and its collection's path), their originals, settings and LUTs. The
> puller takes them through its own receiving routes in-process, so pulled and sent
> versions merge alike; it remembers its cursor (`pulled_seq`) and what it took
> (`pulled_settings`, and `sent_versions` so its own sendings skip it), and the source what
> was pulled (`pulled_versions`, the base when the copy comes home). A failed version stops
> the pull at it, and retrying goes on from there. A link (`remote_instances.link`, Settings'
> Edit…) is one-sided: the instance that can reach the other pulls, then sends what changed
> here since (`pushed_seq`), every `LINK_MINUTES` (5) and on Sync now; nothing is needed on
> the other side but a token allowing both. Trash follows by setting (`sync`'s `trash`,
> `/api/transfer/trash`, `trashed_via = 'instance'`). Receiving what's already there
> changes nothing (no history splice, no render), so rounds don't echo. Open: "on change"
> rather than on a timer; deletions for good (only the trash follows); when both sides
> changed the same field, the later round wins rather than asking. A partial copy (a
> laptop short of disk) is phases 5 and 6, below.

Added 2026-12-20. 8.10 sends one way, once: what happens after is the user's problem.
What hurts today, from using a local instance beside rawtisserie.com:

- **Tags drift.** Tags are paths, with no id: a rename or merge on one instance is
  unknown to the other. The sender's old tags arrive again with every photo, to be
  migrated again; and a copy sent again _loses_ the receiver's renames, since its
  `patch` replaces tags, rating and the rest unconditionally (history is merged, with
  "Sent from …", but metadata isn't).
- **Presets and styles** go only with "send everything", and only as they are then: a
  change made since needs everything sent again; a deletion never travels. User tags
  (`user_tags`, shortcuts), saved searches and export settings never travel.
- **Copies sent back come back as new versions.** A copy's origin is always the sender's
  own `(instance, version id)`, so a photo sent A → B, edited on B and sent back is a
  second version on A rather than an update of the first.
- **No pull** (8.10's note): only the side that can reach the other sends, so a server
  never sends to a laptop.

The phases, each useful alone:

1. **Receive without undoing (M).** A copy keeps what it was last sent (`origin_patch`,
   beside `origin_revision`); sent again, a field changed here since keeps its value
   here (tags as a three-way set merge), as history already does. Tags arriving go
   through the receiver's redirects (8.19, which this makes the first step). An origin
   naming this instance updates its own version (needs the copy's origin sent along
   with its own: `SentVersion.origin` gains `source`, so `PROTOCOL` 3).
2. **The rest follows (M).** Each transfer also sends what changed since the last one to
   that instance: presets, styles and LUTs (by origin, as today), deletions as
   tombstones, user tags and shortcuts, redirects (applied there as renames, so the
   other side's own tags move too), saved searches. A setting per connected instance
   says which of them it takes.
3. **Pull (L).** A read token (a `pull` scope, read-only, like a share's) and a change
   feed on the source (`GET /api/transfer/changes?since=<cursor>`: versions, settings,
   tombstones, by a per-user sequence). The puller fetches what it lacks, originals
   optional ("metadata and previews only", fetched on demand: 10.4's fast copy fits).
   Sending becomes the same feed read by the other side, so both directions share one
   code path.
4. **A link between two instances (L).** Connected once, both ways: sync runs on change
   and on a timer, each side keeps a cursor of the other's feed, and Settings shows what
   it's waiting on. Trash and deletions follow, or not, by setting.
5. **Which photos (M).** Added 2026-12-20: a large library doesn't fit on a laptop, and
   today a pull or a link takes all of it (only a sending from the library can be a
   selection). A connection gets a filter, the library's own search (collections, tags,
   rating…, kept like a share's `query`, following tag renames), and its pulls and sends
   cover only what it matches: the feed takes the filter (`whereClause` on the source,
   with the puller's query sent along), the link's sending its `targetClause`. Settings
   still follow whole. Open: a photo that stops matching (its copy stays, no longer
   updated, or goes to the trash there by setting), and one matching on one side only
   (a tag added on the laptop: sent anyway, as it's a copy).
6. **Copies without their original (L).** A copy may be kept with its edits, metadata,
   previews and fast copy (10.4, a few MB) but not its original: `photos` gains where the
   original lives (the connection, and the version there), `storage_key` empty. The
   library, the loupe and the developer work from the fast copy, as they do before the
   original arrives; what needs the original (High-res, exports, raw denoise, the focus
   map if never measured) fetches it from the other side through the pull feed
   (`/api/transfer/pull/originals`) into a cache evicted by size, outside the quota.
   Per connection: originals always, never, or for what a second filter matches (picks,
   the last year). Unreachable, the other side's originals are unavailable and the app
   says so rather than failing. Shares the idea of 8.25's originals living elsewhere
   (there, a folder; here, an instance): one `originalSource` for both. Open: whether a
   copy without its original can itself be sent on (only to an instance that has it, or
   with the original fetched on the way), and keeping a deleted original's last copy
   (7.8: the one holding it warns before it goes).

Open: whether a link is symmetric or has a primary (whose tag schema wins when both
renamed the same tag; redirects commute only when they don't conflict); what a link does
with photos only one side has the original of (7.8, 8.25); and whether shares between
instances (8.18 phase 5) reuse the pull feed.

### 8.25 A desktop app, with originals where they are (XL)

Added 2026-12-20, its direction set the same day. Someone with a folder of RAW files on a
laptop wants to install an app and open it, as with any RAW developer: no Docker, no
Postgres, no browser tab, no copy of every original into a store. Today a local
instance is the server's Docker image or a development checkout, and every original
goes into `STORAGE_DIR`, doubling the disk a collection takes. A desktop app also lifts
what the browser restricts: folders read and watched in place, sidecars written next to
the files, one engine on every platform (Firefox's P3 and WebGPU gaps, 2.8, gone), and
later the pipeline native (M6 step 1) on the same machine.

- **Shell: Electron (recommended) over Tauri.** The server is Node (TypeScript run by type
  stripping, `sharp`, `onnxruntime-node`, wasm): Electron runs it unchanged in a utility
  process, its Node new enough (the repo wants 24) and its native modules rebuilt for it;
  the window shows the same web app from it. Its Chromium gives WebGPU and P3 everywhere.
  Tauri is lighter but would need Node as a sidecar binary beside it, two runtimes to
  ship; its one gain, Rust in the shell, Electron gets through a N-API addon of the
  pipeline crate (M6 step 1). Cost: ~150 MB installed, and updates to sign and ship
  (electron-builder, auto-update).
- **Database:** Postgres stays (pgvector, the migrations, `@databases/pg`), embedded:
  Postgres binaries per platform with pgvector built in, run by the app in its data
  folder on a free port (as `deploy/db` builds it for Docker). PGlite (Postgres in
  wasm, pgvector included) avoids shipping binaries, but is single-connection and slower
  on 40k versions: to measure before choosing.
- **One user, signed in already:** the app makes its account on first start and opens
  in the library; sign-in, invitations and quotas are off (a mode of the server, like
  `LANDING_PAGE`). It's still an instance: it sends to and pulls from others (8.24).
- **Originals where they are:** folders the user adds (`library_roots`: path), photos
  with `root_id` and `relative_path` and no `storage_key` (7.8's schema, shared). The
  object store reads them through a read-only `FolderStore`, by the same `ObjectStore`
  interface, so renders, zoom tiles, fast copies, kept denoise and exports don't change;
  what we make stays in the app's store. Nothing outside a root is read (paths resolved
  and checked). The server's Docker image may take the same folders, mounted, later.
- **Import is a scan,** not an upload: walk a root, skip known files (name, size, time,
  as `findKnown`; hash when they differ), hash new ones and take them in as `ingestFile`
  does without moving the file. Sidecars and embedded tags read there (`fileTags.ts`,
  `importedEdits.ts` move to `packages/`, as 8.21 noted), collections from the folders.
  A watcher (the OS's events) keeps it current; a rescan by hand meanwhile.
- **Files that move or go:** missing on a scan, a photo shows a badge and keeps its
  renders; one found elsewhere under a root with its hash is the same photo (moved). The
  trash never deletes a file in a root unless asked.
- **Writing back** (later): XMP sidecars of tags, rating and label, as darktable and
  Lightroom read them.

Phases: (1) the server in Electron with embedded Postgres, its own store, one user: an
installable app of today's features; (2) folders in place, scans and the watcher; (3)
signing, auto-update, installers in CI for macOS, Windows and Linux; (4) the native
pipeline (M6 step 1) for renders and exports. Open: Postgres embedded or PGlite (measure);
whether the browser's folder import (8.2) on a server offers "keep them where they are"
when it can see the same folder; how the app and rawtisserie.com split a library (8.24's
link, 7.8's originals in one place only).

---

## M9 — Branding (M–L, before 1.0) — started

- **Logo:** a mark and wordmark for the 🍗 name. Favicon, app icons and an OpenGraph
  image. Being tried in the app since 2026-11-25 (`components/Logo.tsx`, the favicon, the
  menu button, the login page, the `/develop` landing): a drumstick whose skin is a Bayer
  sensor's photosites, raw (sensor colours) at the tip and cooked towards the bone, flat
  when small, shaded strips when large. The rounds of ideas are on `/ui/logo`. Still to
  do: app icons (PNG, manifest) and the OpenGraph image.
- **Typography:** in the app since 2026-11-10, still being tried: **Geologica** (since
  2026-11-11) for headings, body and small uppercase labels (the `label` font token),
  **Lilex** for values that change as you edit (the `numeric` token: slider readouts,
  history numbers, mask ranges, the developer's camera/exposure line). Both Google
  Fonts (OFL), self-hosted with Fontsource. Inter is gone (no longer a fallback or on
  `/ui`). Tried before: Big Shoulders + Chivo Mono (Big Shoulders doesn't read at the
  panels' small sizes), Anybody + Lilex (Lilex for all text is wide: labels wrapped, the
  flag filter overflowed), Barlow Semi Condensed + Lilex (too narrow: rows of similar
  sliders, as in colour balance, were hard to tell apart), Asta Sans (Korean-first: its
  ellipsis is centred, even CSS truncation's). Geologica was picked from a sheet of a dozen
  (Golos Text, Schibsted Grotesk and Atkinson Hyperlegible Next were the runners-up).
- **Spinner:** a branded loading indicator instead of the default one. Reuse it for
  long loads (RAW decode, first render) with a progress hint.
- **Landing page (L, before 1.0) — first version 2026-12-07:** `rawtisserie.com`
  (production since 2026-11-30) is both the project's front page and the app: signed
  out, `/` shows a landing page; signed in, the library as today. Decided 2026-11-30
  against putting the app on `app.rawtisserie.com`: on one origin the server sees the
  session cookie and picks the page, and moving the app again later would sign everyone
  out once more. Built 2026-12-07 as a route of the web app (`landing/`, lazy, shown by
  `pages/HomePage.tsx`) behind `LANDING_PAGE` (off: the sign-in page, as self-hosted
  instances want): the pitch, the two ways in (`/develop`, signing in; "by invitation
  only" there and on the sign-in page while sign-up is closed), the library's photos,
  features, privacy and self-hosting. Below the fold, a demo developer (`landing/Demo.tsx`)
  mounted when scrolled near: five landscape RAW files binned down to DNGs of 2–3 MB
  (`examples/demo_raw.rs`), each starting from scratch (the default recipe, auto-tuned)
  in its version's geometry, developed by the real pipeline with exposure, white balance, filmic auto-tune,
  contrast, toe and shoulder, vibrance, saturation and the white-preserving mixer (hues
  capped at ±55°), hold-to-compare and reset. `npm run test:landing`. Screenshots of the
  library and the developer 2026-12-08; since then too, the server marks a signed-out
  visit to `/` (`landingPage.ts`), so the page shows without a spinner while the API
  answers. Rewritten 2026-12-14 from a review of its messaging: the headline kept, a
  subhead with fast mode, editing anywhere and sharing; the demo replaced by a still of
  the real developer (the showcase's, opening it) and a button for one's own file; three
  promises (safe, fast with phones and the spotlight, serious processing), sharing,
  agents, who's behind it and an FAQ (safety, cameras, leaving, darktable, cost,
  offline). Screenshots by `scripts/app-screenshots.mjs`, signed in (the phone's too since 2026-12-18).
  Repositioned 2026-12-18 around what sets it apart: decentralised ("Decentralised
  tools for photographers with better things to do", and a "Decentrawhat?" section:
  instances, ours or one's own, and moving between them) and native speed in a browser
  (the GPU work, with figures from `docs/PERFORMANCE.md`). The demo is back after the
  gallery, restyled, with each frame's time and engine once edited; every section shares
  one layout (`Section`, `Points`). Two FAQ answers added (decentralised, native speed).
  Speed edit's section replaced the spotlight's, drawn as its keys (`SpeedKeys`), and the
  demo takes its keys (QWERTY or AZERTY), warming up to show a frame's time from the start.
  Fast mode got a section of its own, and a Modules section (glow, multiple exposure,
  colour primaries, colour balance, grain, raw denoise) follows Processing; "Other goodies"
  (sharing, agents, focus areas, export presets) replaced Sharing and agents.
  Still to do there: a visual of fast mode (a timed recording), a description search's
  screenshot from a signed-in library, the gallery's before/after on hover, the author's
  photo, HEIC files (the FAQ names it once they open). Still to do: hosted plans or sign-up when they exist,
  a link to the docs once they're a site (`docs.rawtisserie.com`), SEO (the page is
  rendered in the browser: a prebuilt static page later if it matters), the OpenGraph
  image.
- **`/develop` page:** the public developer is the front door. Give it a proper landing
  state (drop zone, short pitch, sample RAWs to try, link to sign up) and polish its
  empty and loading states.
  **Another file while one is open (M):** the developer takes a file only from its empty
  state. A file dropped on it while one is developed, or picked with an Open button in
  its header, should replace it, after asking whether to export the current edit or
  discard it (what `LeaveWarning` guards today). The same in a share's developer, where
  edits aren't saved either: there the new file opens in the public developer. Open: the
  dialog's choices (export first, discard, cancel) and whether "export first" runs the
  export dialog or the last export's settings.
- Check light and dark themes (`_light` before `_dark` in semantic tokens).
- **Light theme for the app (after 1.0):** the app is dark only (`class="dark"` in
  `index.html`), though the semantic tokens have their light values (`/ui` shows both).
  Still to do: a setting (dark, light, the system's), the image's surroundings in the
  developer and the loupe (which should stay dark or neutral grey for judging photos:
  the loupe's details are forced dark today), and a pass over every page.
- **Design system (M):** with the new fonts, settle the UI's vocabulary before it grows
  further, and make it visible:
  - A component gallery: a `/ui` route in the app, everything on one page (decided
    2026-11-10: no Storybook for now). Started 2026-11-10 (`pages/UiPage.tsx`): type
    scale, colours, buttons, the four view switchers, `ParamSlider`, the three section
    headers, fields, culling controls, with a dark/light toggle. Still to add: mixer views, curve editors, the film
    roll, the tag input with completion. `npm run test:ui` renders it in every mode and
    can save screenshots (`UI_SHOTS=dir`): a base for visual regression later.
  - Typography: the faces as tokens (see above), and a small set of text styles (today it's `2xs`,
    `xs`, `sm` ad hoc, headings as `Heading size="xs"` uppercase in some panels and
    sentence case in others). Tabular figures wherever numbers change during a drag.
  - One pattern per job. Switching between views is done four ways today: `Tabs`
    `line` (module pages, mask ranges), `Tabs` `subtle` (mixer views, colour balance
    ranges, tone channels), `SegmentGroup` (library filters, style modes) and attached
    `ButtonGroup`s (shape tools). Guidelines: tabs for pages of a panel, a segmented
    control for a choice of value, attached icon buttons for tools; then migrate.
  - Same for section headers (the filters' uppercase headings, the info panel's,
    `ModulePanel`'s), spacing in panels, and the collapsible pattern (the filters'
    "Technical", module sections).
  - Modules (2026-11-10): blocks on `bg.panel` over the panel's darker `bg`, with gaps,
    instead of separator lines (a bar on the side, coloured by state, was tried and
    dropped: too busy). Titles 12 px bold; the switch is always rightmost. The other
    panels (library sidebars, scopes and history) could follow the same surfaces.

---

## M10 — Responsive design

The app is unusable on a phone today: the library's sidebars, grid and loupe, and the
developer's panels, assume a wide window.

- **10.1 Library and settings (M–L, before 1.0) — done** 2026-11-16. Below `md` (768 px,
  `useNarrow`): the filters (with the sort) and the info panel open as drawers
  (`PanelDrawer`: from the side, and a sheet from the bottom), the grid has its own
  columns (2–6, 3 by default), a tap opens the loupe and a long press selects, after which
  taps add or remove and a selection bar (Details, Select all) replaces the status bar.
  The loupe swipes between photos and pinches with two fingers (`useZoom`, Android too;
  iOS's gesture events are ignored while fingers are down), with larger culling buttons.
  The trash works the same way; the settings and admin pages fit in one column (the admin
  tables scroll sideways in their card); tag shortcuts aren't shown on phones. Import
  goes through the phone's file picker (files only: folders and cards stay desktop).
  The developer wasn't offered then (10.2). `test:library` and `test:ui` have phone cases.
  2026-11-19 (NOTES.md): the loupe scrolls down to the photo's info panel (without its
  preview, rating, flag and label: the loupe has them), the photo shown selected
  meanwhile. Capture lines (loupe, developer, info panel) put the settings first: focal
  length, aperture, shutter speed, ISO, then the lens and the camera last (`captureLine`).
  2026-12-05 (#9–#11): Back closes the loupe (an entry of the history of its own,
  `useBackCloses`), its bar's toggles are in a menu, and another version picked in its
  details is the one it shows. Not done: pinching the grid to change its
  columns, swiping a sheet closed.
- **10.2 Developer (L) — started** 2026-12-08. The layout first, rendered on the phone
  in wasm (rendering on the server waits for a measure on real phones): in portrait the
  image above the controls (`usePhoneLayout`: below `md`); held sideways (under 30em
  high), beside them. The image takes up to half the screen, less when its shape leaves
  room (a landscape photo held upright), which the controls get (`phoneImageTracks`). Both are areas of one grid (`LAYOUTS` in
  `DeveloperView`), so turning the phone mounts nothing again. The header has Back to the
  library and one menu: the scopes and the history (they take the controls' place, with a
  close button rather than folding), Styles and Compare (their own menus, opened under the header: zag opens
  submenus beside their menu, which a phone has no room for, `DetachedMenu`) and Export.
  Shift+click on presets and styles has a + at the end of each row (everywhere, as a
  visible way). History's compare buttons show without hover. The bars of the modes that
  take the image's clicks (crop, guides, drawing, picking) are above the controls, not
  over the image (`mode`, `ModeBarCompact`), with finger-sized buttons and hints for taps;
  the guides' selection buttons are a menu there. Comparing has a bar there too (what's
  compared, Change…, Done), as a phone has no Esc and the header's menu hides the way out. The status bar is at the bottom:
  save state, render time and zoom, with the view toggles in one menu, and no readout or
  zen. The loupe's menu has Develop. No film roll there. In a browser: `test:phone`.
  Speed on a phone was found acceptable (2026-12-08); the network is the slow part.
  Sliders under a finger (`ParamSlider`'s `followTouch`): the panel scrolls
  (`touch-action: pan-y`), and only a drag that starts sideways moves the value,
  relatively, from anywhere on the slider, its label too; once started it keeps the finger
  to its end (the touch's events lead if the browser cancels the pointer, as iOS does when
  a finger slows down). A quick tap on the track sets the value there, as a click; two
  reset it.
  Open: the curve editors take every touch (`touch-action: none`: their drags go both
  ways), and a mask's range bars a touch on their shape, so a scroll starting on one
  edits it (only a node or a handle, under a finger?); drawing shapes, guides and
  cropping by touch (handles are small); swiping to the next photo, as the loupe does.
- **10.3 On the home screen (S) — done** 2026-12-08. A web app manifest
  (`apps/web/appManifest.ts`, a Vite plugin) opens the app on its own, without the
  browser's bars (`display: standalone`), with icons made from the logo's mark
  (`scripts/app-icons.mjs`) and iOS's tags. Its files are under `/assets/`, hashed, as the
  server serves no other folder. No service worker: nothing works offline, and nothing
  needs to yet. On iOS a home-screen app has its own cookies: it signs in once more.
  `test:phone` asks Chromium whether it's installable.
- **10.4 Fast mode for phones and slow connections (L) — done** 2026-12-12. Opening a
  42 MP RAW on a phone downloads 40–80 MB. The library's developer now opens a **fast
  copy** first (2–6 MB) on phones, and on desktops whose last downloads were slow, and
  says so in the status bar: the save indicator becomes Fast mode's (a cloud with a bolt),
  whose menu tells what's shown, switches to High-res, and sets when Fast mode is used
  (Automatic, Always, Never: the device's, `develop/fastMode.ts`). The app never says
  "proxy".
  **The copy** (`crates/pipeline/src/fast.rs`, `RTFAST1`): the Bayer mosaic binned by
  `block` = ⌊long side / 2,400⌋ (none under 2: small files, X-Trans and images have no
  copy), each cell the mean of its colour's photosites (saturated when the mean is, as
  renders bin), on a square-root curve from just below black, at **10 bits**, predicted
  from same-colour neighbours (LOCO-I's median), residuals as low/high byte planes,
  deflated. A JSON header carries what decoding read (levels, matrices, white balance,
  metadata, the lens profile). It **opens at the original's size** (`Source::Fast`, each
  photosite reading its cell), so crops, masks, lens correction and spatial settings are
  the original's, and an edit made on it is the same edit. 25–43 MB files → 1.9–5.6 MB;
  renders at 1,200 px within 0.03–2.4 levels of the original's, +3 EV too (`tests/fast.rs`).
  **The server** makes it the first time it's asked for (`GET /api/photos/:id/fast`, and
  through shares that give originals), in the zoom worker (~0.5–0.9 s with the fetch and
  decode, ~0.2 s to encode), and keeps it (`fast/<storage key>.<FAST_FORMAT>`, outside the
  quota, deleted with the photo; an empty file says there's none).
  **The page** (`LibraryDeveloper`): an original already in the browser opens as is;
  phones and Always open the copy and download the original only when asked; Automatic on
  a desktop opens the copy when the original would take over 4 s at the speed downloads
  last went (`knownSpeed`, measured by `fetchOriginal`: Safari has no Network Information
  API), then downloads the original behind it and swaps it in (the worker loads it; every
  view renders again). Exports download the original first; raw denoise and focus areas
  ask for High-res (a copy can't be denoised, and would look all blurred); a multiple
  exposure blends in the other photo's copy too (`/api/originals/:sha256/fast`, and through
  shares), its original once in High-res; zoomed past what
  a cell stands for, the indicator turns orange. `test:library` covers Always, Automatic
  and a multiple exposure.
  **Spiked first**: 8 bits fails pushed photos (posterised, tinted shadows), and lossy image
  codecs on the Bayer planes worse (8 bits only in sharp and canvases, colour blotches once
  pushed; AVIF took 22 s on the VPS). 9 bits is barely visible, 10 indistinguishable. The
  spike's zstd became deflate: flate2 was in the pipeline already (exports), so the wasm
  gains no decoder. No prefetching from the loupe: it's used for much more than
  editing. Open: timing a real phone's decode of a copy, and whether auto-tunes resolved
  on a copy (written into the history like any) should wait for the original.
