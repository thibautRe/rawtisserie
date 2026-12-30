# Image modules

Notes on the pixel modules: what they port from Ansel and darktable, and where they
deviate. The pipeline around them is in [ARCHITECTURE.md](ARCHITECTURE.md).

## Filmic

`crates/pipeline/src/ops/filmic.rs` ports Ansel's `filmicrgb`, limited to what Ansel ships
by default: the v3 spline with "perceptual" sigmoid toe and shoulder, auto hardness,
and colour science v8 "AgX" with all five bleach variants. Highlight reconstruction,
deprecated in Ansel, is left out. Defaults match Ansel's for RAW files (white +3.15 EV,
black −8.85 EV, contrast 1.18, latitude 10 %, medium bleach) together with the +0.7 EV
push for RAW files (the recipe's hidden `exposurePush`, before the exposure instances). One deviation in the controls: Ansel's latitude and shadows/highlights
balance are replaced by independent **toe** and **shoulder** settings (the linear share of
each side of middle grey; higher means more contrast); toe = shoulder = 10 % is Ansel's
latitude 10 %, balance 0.

**Auto-tune** measures as Ansel's `autoset` does, but places white and black
differently. It measures filmic's input over the image as displayed (after crop): the
scene's white from the brightest max(R, G, B), its black from the darkest luminance,
ignoring the extreme 0.01 % at each end so that a few noisy or hot pixels can't decide
the range. Then (`filmic::AutoTune::Widen`) it keeps the default range and widens either
end only where the scene goes past it. Ansel puts white and black on the scene's own
extremes, which stretches a scene with a short range (fog, an overcast day, a dim room)
to black and white and crushes its shadows; that is still there as **Max range**
(`AutoTune::Fit`), the button beside the wand. Either way the range is then scaled by
_dynamic range scaling_.

## Colour calibration

`ops/calibration.rs` ports Ansel's `channelmixerrgb` ("color calibration"), the way Ansel
does white balance: the base image is balanced with the camera's _reference_
multipliers, which make D65 light neutral, and colour calibration adapts the scene's
light to D65 with CAT16 (or linear Bradford, XYZ, or none). Every recipe starts with an
instance set to the **as-shot** light, which follows the file; the illuminant can also be
daylight or black body at a temperature, a CIE standard (A, E, F1–F12, LEDs), a custom
hue/chroma, or detected from the image (Ansel's "surfaces" and "edges", which are rough
guesses). It also does gamut compression and mixing in the adaptation's space: channel
mixer, colourfulness, brightness and grey (monochrome). The channel mixer can also be
edited as primaries, as in Ansel (`packages/pipeline/src/mixer.ts`): each input
channel's hue and purity plus the white's hue, purity and gain, or a white-preserving
rotation and saturation per channel. These views read and write the same 3×3 matrix; a
mix that shifts the white can be reduced to its white-preserving part. Blown highlights are clipped at
the as-shot white in the base stage, so they stay neutral. Deviations from Ansel, mainly
from the D65 working space, are listed in the module. Recipes from before v6 had
warmth/tint instead; it is folded into the channel mixer when they're read.

### Log mixing

Ours, not Ansel's (`ops/log_mix.rs`, roadmap 4.20; last under the mixer's sliders, with
an "i" saying what it does): both colour calibration's mixer and each of colour balance's
range mixers have a `logMix`, 0 … 1, that reads the same matrix
by ratios rather than amounts of light, as film layers act on one another. A matrix `M`
sends grey to its row sums `r`; in log, each output channel is the weighted geometric
mean of the inputs, `r_i · c_i · 2^(Σ_j D_ij log₂ c_j)` with `D = M / r − I`. So greys
and tints are exactly the linear mix's (every mixer view keeps its meaning), the identity
changes nothing, and a channel near zero stays near zero instead of going negative. The
result is scaled to the linear mix's luminance, then blended with it by `logMix`. Channels
are read at least 2⁻¹⁰ of the brightest one; a row that sends grey to black or below stays
linear. Calibration mixes in the adaptation's space, where grey isn't equal channels, so
it reads `c / g` with `M · diag(g)`, `g` the grey there: the white the adaptation lands
on, not where the input's equal channels go (under another light, that's its colour). Colour balance blends its ranges'
amounts by their weights, as it blends their matrices, and reads only its ranges' mixes
in log: the adaptation to a range's light stays linear (a change of light, which a log
reading wouldn't neutralise), so a temperature renders the same at any amount. Log is the
default (100 %) for new recipes; a mixer stored without `logMix` reads 100 % when its rows
are the identity (nothing renders differently) and 0 % when they were edited, as it
rendered then (`default_log_mix` ↔ `defaultLogMix`). Folded white balance (before v6) and
darktable's imported mixers stay linear. Calibration's mixer also has a
strength (`mixerStrength`, 0 … 2): its matrix becomes `I + s·(M − I)` before anything
else reads it (colour balance has its module's strength instead).

## Colour balance

`ops/color_balance.rs` merges two Ansel modules: the master tab of `colorbalancergb`
(hue shift, vibrance, and linear chroma, perceptual saturation and brilliance, globally
and per range, with its dt UCS gamut mapping) and `splittoningrgb` (per range, a CAT16
correction from a light's temperature, 6504 K changing nothing, and a 3×3 channel mix,
edited with colour calibration's mixer views). The shadows, mid-tones and highlights are
two logistic steps along the luminance (a fulcrum, a mid-tones width and two fall-offs),
so their weights always add up to 1: the same settings in every range act like a global
one, and the range matrices blend like a mix of lights. The settings tab draws the
weights and can show each range over the image. Ansel's 4 ways and contrast are left out
(the mixers cover tinting, the tone curve contrast). A strength, ours, applies the whole
module's change in ratios, each channel `in · (out / in)^strength` (read at least 2⁻¹⁰ of
its pixel's brightest channel), 0 … 200 %: past 100 % the change goes further without
leaving the positives, which a mask's opacity can't do. The film looks
(`FILM_LOOKS` in `presets.ts`) are presets of its Master and Mixer groups: chroma, which
keeps luminance (it comes after the mixers, so a look that tints strongly leaves it at
0), and per range a tint and moved primaries, or rows the primaries can't show (Purple
foliage's swapped layers, Redscale's tinted monochrome), with log mixing on, so they
leave brightness and contrast alone and keep the instance's ranges and strength.
`cargo run --release --example film_looks` draws looks over photos side by side
(`packages/pipeline/scripts/film-looks.ts` writes the built-in ones for it). Recipes from before v7 had colour
(saturation/vibrance) and shadows/highlights instead; they become colour balance
instances, approximately, when they're read.

## Colour primaries and contrast equalizer

`ops/primaries.rs` ports Ansel's `colorprimaries` (and the parts of `colorequal_shared`
it uses): six control colours edited in dt UCS hue/saturation/brightness, spread over
all colours by a local field around the grey axis of HLG-encoded Rec.2020, baked into
a 3D table. The one deviation: the table stores each colour's linear change, which
skips the HLG decode per pixel and leaves colours outside the edits' reach untouched.
It is as close to the exact field as Ansel's table.

Beyond Ansel (roadmap 4.21), the control colours are a list (`colors`, up to
`MAX_CONTROL_COLORS`, 12) of positions on the hue circle rather than a fixed six: each
sits on the gamut's edge at its angle around the grey axis (Ansel's six on its corners),
and edges join neighbours on that ring, so an orange is edited without moving red or
yellow. Recipes from before name Ansel's six (`red` … `magenta`) and read as them. A
colour picked from the photo keeps its area (sensor coordinates), and the module's
auto-tune places it again at the hue it reads there on the module's input
(`Developer::color_positions`), so it follows edits made before it; moving it by hand
forgets the area. With Ansel's six, the anchors are Ansel's, in Ansel's order. Each
control colour also has a hue contrast, which pushes the hues on either side away from
it (or pulls them in). It isn't an anchor's edit: the field's hue smoothing would
average it with the colour's own anchor, so hues beside the colour would hardly move.
It's a warp of the hue circle (`HueWarp`), added to each node's rotation: at 100 % the
hue halfway to a neighbouring colour lands on it, up to 200 % (hues then cross). Its
split moves the strongest push from halfway towards the colour itself, so the hues on
either side of it part. Presets and styles keep the colours' places, not their areas.

`ops/equalizer.rs` follows Ansel's `atrous` (contrast equalizer): an edge-aware à-trous
wavelet decomposition with per-band gain and denoise curves over detail size, from 5 px
to a fifth of the image. It deviates for speed: it decomposes log₂ luminance and colour
relative to luminance instead of Lab, so exposure only shifts the residual, and each
5×5 edge-aware filter is applied as a row pass then a column pass. Luminance and colour
are decomposed separately, and a neutral one is skipped. Thresholds and edge weights
are converted from Lab units at about 12 L* per EV and 50 a*b* per unit of colour.

## Film grain

`ops/grain.rs` follows Ansel's photographic grain (`crystgrain.c`): layers of
silver-halide crystals (random polygons, a Poisson process covering `filling` of each
layer) each print the mean of the light left over their surface, taking it from the layers
below. Simulated on the photo, that's dozens of passes over every pixel at every render,
and a pixel depends on everything printed before it in the image. The module takes two
shortcuts, checked against a port of Ansel's simulation on photos:

- The model is homogeneous (twice the light prints twice the tones), so on even light it
  is the light times the grain of a flat field. Where the light varies within a crystal,
  the crystal averages it: the photo blurred by the measured width of the response to an
  impulse, times the flat field's grain, is within 0.03 EV (25 % filling) to 0.055 EV
  (85 %) of the simulation on the photo (blurred 3 × 3). The flat field's grain alone,
  without the blur, keeps the photo's digital sharpness.
- The flat field's grain is one wrapping tile (512² pixels), simulated once per setting
  (70–170 ms natively) and kept. Renders average it under each output pixel, from cells
  fixed in the frame that each show it from a random offset and cross-fade (keeping its
  variance), so that it doesn't repeat. Larger grain is simulated on a coarser tile.

Grain is the last spatial stage, before exposure: the negative's grain, which the point
modules after it shape as a print would, without simulating again when they change. Other
deviations (each layer printed at once, so that the order of the crystals doesn't matter;
the exposure restored from the tile's mean; colourfulness relative to each channel) are
listed in the module. Crystal sizes are in the photo's pixels, like every spatial
parameter, so a reduced render or export shows the full-size grain scaled down (as a scan
would); **Size relative to: Output** sizes them in the render's pixels instead, the same
grain at every zoom level and export size, which keeps it visible in small exports. Ansel's
default (25 % filling) is the "B&W grain" preset; ours is a
milder 60 %.

## Retouch

`ops/retouch.rs` follows Ansel's `retouch` and `heal`: spots heal (copy the source, then
blend it into the target's surroundings with a Laplace solve on square roots), clone,
fill with a colour, blur, or inpaint (ours: the same Laplace solve on the pixels, from
the ring around the shape, with no source; for spots a few pixels wide). They work on the base image, in the sensor frame, so they
stay put when the crop, rotation or lens correction changes. The base is retouched in
place, and each spot keeps the pixels it overwrote, so moving a spot only redoes the
spots, not the demosaic. A zoomed-in region develops a patch that also covers what the
spots touching it read. The heal solve starts from a coarse-to-fine estimate and stops on
the mean change per pixel rather than Ansel's total; deviations are listed in the module.
In the developer, the spots are drawn over the image (`develop/ShapeOverlay.tsx`) through
the frame's sensor mapping, which the pipeline worker sends with each render.

## Masks

Any module before filmic (except retouch, lens and geometry) can have a mask
(`ops/mask.rs`): a list of parts, each a drawn shape, a smooth range of luminance,
saturation, hue or an RGB channel measured on the module's input, a range of one of the
photo's maps (its depth, or how surely each part is sky: `maps.rs`), or where another module applies (its mask), inverted or faded on its own and
combined in order with what the parts above it give (union, intersection, difference or
exclusion). The whole is then feathered (a guided filter that follows the image's edges,
or a blur), inverted and scaled by an opacity. Shapes, maps and other modules' masks
only depend on the shapes, the geometry and the photo, so they are rasterised in the
sensor frame, resampled with the image and cached with the spatial stages; the pool
workers get them with their strip. When the ranges come after them and only intersect
(the usual mask: an area, then the tones or colours within it), and without a feather,
the ranges are evaluated per pixel in the fused pass, so a masked colour slider costs
about as much as an unmasked one. A feathered mask with ranges, or one whose ranges
combine otherwise, is computed whole with the spatial stages instead, on the module's
input: edits before it then re-render like spatial edits.
Spatial modules blend their output through the mask, unless glow
or diffuse masks its source (`Mask::source`): a glow's bright pass is then weighted by the
mask and the light lands anywhere, and diffuse spreads the masked part of its input
(`m·in`) and adds the rest (`(1 − m)·in`), so what's masked spreads past the edge.
Multiple exposure's mask is made on the base instead (`LayerMask` in
`ops/multiple_exposure.rs`), before retouch and geometry: shapes rasterised in the sensor
frame at the base's binning, ranges measured on this photo alone, the feather reading a
margin developed around a patch, so regions match. Its key is part of the layer's, so
editing it develops the base again; it can't reuse another module's mask.
The editor lists a mask's parts (shapes from the shape tools, the rest from an Add menu),
shows the mask (or one of its ranges alone) in yellow over the image, and can paint the
module's input as luminance, saturation, hue or one channel in the colours of the range
sliders' tracks, to see how the image is laid out along each. It edits a mask's shapes
with the same overlay as retouch.
