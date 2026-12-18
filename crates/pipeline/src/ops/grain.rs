//! Film grain: the image as stacked layers of silver-halide crystals would print it,
//! after Ansel's photographic grain (`src/iop/crystgrain.c`, GPL-3.0-or-later).
//!
//! Ansel's model, in short: each layer of the emulsion is a Poisson process of crystals
//! (polygons of random size, shape and orientation, from a bank of 16 per layer) covering
//! `filling` of its surface. A crystal averages the light left over its surface and
//! prints that one tone (capped by how much a crystal may catch, `capture`), taking it
//! from what the layers below receive. The printed tones, summed over the layers, are the
//! image: no detail finer than a crystal survives, and the grain is the crystals' edges.
//!
//! Simulated on the photo, that costs dozens of passes over every pixel at every render
//! (seconds per megapixel, and the crystals at one place depend on everything printed
//! before them in the image, so regions can't be rendered on their own). Two things make
//! it cheap here:
//!
//! - **The model is homogeneous**: twice the light prints exactly twice the tones. On a
//!   region of even light `I`, the result is `I · G`, `G` the grain of a flat field, the
//!   same for every photo. Where the light varies within a crystal, the crystal averages
//!   it: measured against Ansel's simulation on photos, `(I ⊛ K) · G` with `K` a Gaussian
//!   as wide as the response to an impulse (crystals mixing neighbouring light) stays
//!   within 0.03 EV (25 % filling) to 0.055 EV (85 %) of it, blurred 3 × 3, where `I · G`
//!   alone keeps a digital sharpness (0.07–0.11 EV off, and visibly so).
//! - **`G` is a seamless tile** ([`TILE`] pixels square, wrapping around), simulated once
//!   per set of parameters and kept (per thread, [`CACHED`] of them), and `K`'s width is
//!   measured on a smaller one (`PROBE`) with impulses. A render then costs a blur, a
//!   resampling of the tile at the render's scale (box-averaging its pixels under each
//!   output pixel, so that a reduced render shows the grain the full-size one would,
//!   averaged) and a product. So that it doesn't repeat, cells fixed in the frame each
//!   show the tile from a random offset, cross-fading into their neighbours
//!   (`detiled`). Grain larger than [`MAX_SIZE`] is simulated on a coarser tile (as
//!   many crystals per tile), sampled the same way.
//!
//! Grain relative to the output ([`GrainRelativeTo::Output`]) is all of the above with
//! output pixels taken for full-resolution ones: the same grain, in pixels, at every scale.
//!
//! The stage is the last spatial one (before exposure, in linear Rec.2020): grain is in
//! the negative, so the point modules after it (exposure, colour, the tone curve, filmic)
//! shape it as a print would, and dragging them never simulates again. The grain at a
//! frame pixel depends on its place alone (the cells and their offsets are hashed from
//! the frame), so a region gets the grain the whole frame has there.
//!
//! Deviations from Ansel:
//! - Within a layer, crystals read the light the previous layers left (each layer at
//!   once), not what the crystals before them in the image's raster order left. The
//!   grain's statistics are the same (mean, deviation, skew and autocorrelation within
//!   0.01 on flat fields at 25 % and 85 % filling), the order no longer matters, and the
//!   tile wraps without a seam.
//! - The seed is fixed (every photo gets the same grain), not the file name's. Crystals born at the same pixel are printed one after the
//!   other, each seeing what the previous ones took (Ansel's closed form for sub-pixel
//!   crystals, generalised).
//! - A crystal count per pixel comes from one hashed draw against its Poisson
//!   distribution, the crystal's shape from the same hash.
//! - The exposure is restored by the tile's mean, not Ansel's prediction of it (off by up
//!   to 9 % at high filling).
//! - Crystals are always simulated at full resolution (or the coarser tile's), never at
//!   the render's: Ansel's sub-pixel crystals at reduced scales give stronger, whiter
//!   grain than the full-size render averaged.
//! - Colour grain's colourfulness scales each channel's relative grain around their mean
//!   (Ansel: their absolute residuals, so a saturated colour's grain leaks into the other
//!   channels).

use std::cell::RefCell;
use std::f32::consts::PI;
use std::rc::Rc;

use crate::image::{Image, Rgb};
use crate::ops::filters;
use crate::params::{Grain, GrainMode, GrainRelativeTo};

/// Crystal shapes drawn for each layer; each crystal picks one.
const BANK: usize = 16;
/// Side of the simulated tile, in its pixels (a power of two).
pub const TILE: usize = 512;
/// Side of the tile the blur's width is measured on, and the spacing of its impulses.
const PROBE: usize = 128;
const PROBE_STEP: usize = 32;
/// Widest mean crystal simulated at full resolution, in tile pixels: larger grain is
/// simulated on a tile of `MAX_SIZE / size` pixels per full-resolution pixel.
pub const MAX_SIZE: f32 = 6.0;
/// Subsamples per side of a pixel on a crystal's edge (Ansel's).
const SUBSAMPLES: usize = 8;
/// Smallest crystal radius, in tile pixels.
const MIN_RADIUS: f32 = 1e-3;
const SEED: u64 = 0x1f2e_3d4c_9e37_79b9;
/// Side of the smallest reduction of the tile.
const MIN_LEVEL: usize = 16;
/// Simulated tiles kept, per thread.
pub const CACHED: usize = 4;
const GOLDEN: u64 = 0x9e37_79b9_7f4a_7c15;

/// [`Grain`] at a render scale.
#[derive(Clone, Copy, Debug)]
pub struct GrainOp {
    emulsion: Emulsion,
    /// Colour grain's colourfulness.
    colorfulness: f32,
    /// Output pixels per full-resolution pixel.
    scale: f32,
}

/// What the tile depends on.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Emulsion {
    color: bool,
    filling: f32,
    /// Mean crystal diameter, full-resolution pixels.
    size: f32,
    size_variation: f32,
    layers: usize,
    /// Each crystal's catch, as a gain on a layer's share.
    capture: f32,
    /// Colour only (0 for mono).
    correlation: f32,
    /// Tile pixels per full-resolution pixel.
    resolution: f32,
}

impl GrainOp {
    /// `scale`: output pixels per full-resolution pixel. Grain relative to the output
    /// is simulated and placed in output pixels, as if at full size.
    pub fn new(p: &Grain, scale: f32) -> Self {
        let scale = if p.relative_to == GrainRelativeTo::Output { 1.0 } else { scale };
        let color = p.mode == GrainMode::Color;
        let size = p.size.clamp(1.0, 31.0);
        let emulsion = Emulsion {
            color,
            filling: p.filling.clamp(0.0, 0.95),
            size,
            size_variation: p.size_variation.clamp(0.0, 2.0),
            layers: p.layers.round().clamp(1.0, 64.0) as usize,
            capture: p.capture.clamp(-1.0, 1.0).exp2(),
            correlation: if color { p.correlation.clamp(0.0, 1.0) } else { 0.0 },
            resolution: (MAX_SIZE / size).min(1.0),
        };
        Self { emulsion, colorfulness: p.colorfulness.clamp(0.0, 1.0), scale: scale.max(1e-6) }
    }

    /// Whether it changes the image.
    pub fn active(&self) -> bool {
        self.emulsion.filling > 0.0
    }

    /// The widest the blur may be at this scale (the mean crystal's radius).
    fn max_sigma(&self) -> f32 {
        0.5 * self.emulsion.size * self.scale
    }

    /// How far, in pixels, it reads around each pixel.
    pub fn reach(&self) -> usize {
        if self.active() && filters::blur_active(self.max_sigma()) { filters::reach(self.max_sigma()) } else { 0 }
    }

    /// Makes `img`, whose top left pixel is at `origin` in the frame, grainy.
    pub fn apply(&self, img: &mut Image, origin: (usize, usize)) {
        if !self.active() {
            return;
        }
        let field = field(&self.emulsion);
        filters::blur(img, self.sigma(&field));
        let (w, h) = (img.width, img.height);
        let planes: Vec<Vec<f32>> =
            field.tiles.iter().map(|levels| detiled(levels, field.resolution, self.scale, origin, w, h)).collect();
        match planes.as_slice() {
            [g] => img.pixels.iter_mut().zip(g).for_each(|(p, g)| *p = p.map(|c| c * g)),
            [r, g, b] => {
                let k = self.colorfulness;
                for (i, p) in img.pixels.iter_mut().enumerate() {
                    let d = [r[i] - 1.0, g[i] - 1.0, b[i] - 1.0];
                    let mean = (d[0] + d[1] + d[2]) / 3.0;
                    for c in 0..3 {
                        p[c] *= (1.0 + mean + (d[c] - mean) * k).max(0.0);
                    }
                }
            }
            _ => unreachable!("one or three planes"),
        }
    }

    /// The blur's width at this scale.
    fn sigma(&self, field: &Field) -> f32 {
        (field.sigma * self.scale).min(self.max_sigma())
    }

    /// [`apply`](Self::apply) for the GPU (roadmap 2.8, `develop/gpu/grain.ts`): `img`
    /// (whose top left pixel is at `origin` in the frame), the tile's planes and
    /// everything the shaders read compiled here, so they mirror only the blur's sums,
    /// [`sample`]'s and [`detiled`]'s, and the product. None when it changes nothing.
    pub fn gpu(&self, img: &Image, origin: (usize, usize)) -> Option<GrainJob> {
        if !self.active() {
            return None;
        }
        let field = field(&self.emulsion);
        let (w, h) = (img.width, img.height);
        let sigma = self.sigma(&field);
        let (kernel, radii) = if !filters::blur_active(sigma) {
            (Vec::new(), Vec::new())
        } else if sigma <= 4.0 {
            (filters::gaussian_kernel(sigma), Vec::new())
        } else {
            // Every pass, a radius of 0 too: its running sum isn't quite the identity.
            (Vec::new(), filters::box_radii(sigma).iter().map(|&r| r as u32).collect())
        };
        let (level, reduced) = tile_level(field.tiles[0].len(), field.resolution, self.scale);
        let cell = cell_size(field.resolution, self.scale);
        let (cells_x, cells_y) = (cell_axis(origin.0, w, cell), cell_axis(origin.1, h, cell));
        let (xs, wx) = sample_weights(reduced, self.scale, origin.0, w, 0);
        let (ys, wy) = sample_weights(reduced, self.scale, origin.1, h, 0);
        let offsets = cells_y
            .iter()
            .flat_map(|(ay, ..)| cells_x.iter().map(move |(ax, ..)| cell_offset(*ax, *ay, level)))
            .flat_map(|(x, y)| [x as u32, y as u32])
            .collect();
        let gpu = GpuGrain {
            width: w,
            height: h,
            norms: radii.iter().map(|&r| 1.0 / (2 * r + 1) as f32).collect(),
            kernel,
            radii,
            tile: TILE >> level,
            planes: field.tiles.len(),
            taps: sample_taps(reduced, self.scale),
            xs: xs.iter().map(|&v| v as u32).collect(),
            wx,
            ys: ys.iter().map(|&v| v as u32).collect(),
            wy,
            cells_x: cells_x.len(),
            cell_x: pixel_cells(&cells_x, w).0,
            cell_wx: pixel_cells(&cells_x, w).1,
            cell_y: pixel_cells(&cells_y, h).0,
            cell_wy: pixel_cells(&cells_y, h).1,
            offsets,
            colorfulness: self.colorfulness,
        };
        let tiles = field.tiles.iter().flat_map(|levels| levels[level].iter().copied()).collect();
        Some(GrainJob { gpu, tiles, values: img.pixels.clone() })
    }
}

/// Per pixel along an axis, the (at most two) cells of `anchors` reaching it, by their
/// index there in order ([`NO_CELL`] for none), and their weights.
fn pixel_cells(anchors: &Anchors, count: usize) -> (Vec<u32>, Vec<f32>) {
    let mut cells = vec![NO_CELL; 2 * count];
    let mut weights = vec![0.0f32; 2 * count];
    for (index, (_, lo, _, ws)) in anchors.iter().enumerate() {
        for (i, &weight) in ws.iter().enumerate() {
            let at = 2 * (lo + i);
            let slot = if cells[at] == NO_CELL { at } else { at + 1 };
            assert!(cells[slot] == NO_CELL, "a pixel is in two cells at most");
            cells[slot] = index as u32;
            weights[slot] = weight;
        }
    }
    (cells, weights)
}

/// No cell in [`GpuGrain`]'s per-pixel cells.
pub const NO_CELL: u32 = u32::MAX;

/// A grain step to run on the GPU ([`GrainOp::gpu`]).
#[derive(Clone, Debug)]
pub struct GrainJob {
    pub gpu: GpuGrain,
    /// The tile's planes (one or three), `gpu.tile` pixels square each, one after the other.
    pub tiles: Vec<f32>,
    /// The step's input, `gpu.width × gpu.height`: blurred, then made grainy.
    pub values: Vec<Rgb>,
}

/// What the shaders run ([`GrainOp::gpu`]).
#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuGrain {
    pub width: usize,
    pub height: usize,
    /// The blur: an exact kernel (rows, then columns), or box passes' radii and their
    /// `1 / (2r + 1)` (each a row then a column running sum); neither without one.
    pub kernel: Vec<f32>,
    pub radii: Vec<u32>,
    pub norms: Vec<f32>,
    /// The tile's side, and how many planes it has (one: mono; three: colour).
    pub tile: usize,
    pub planes: usize,
    /// [`sample`]: tile pixels read under an output pixel per axis, and per column (row)
    /// the first one (before a cell's offset) and their weights, `taps` a pixel.
    pub taps: usize,
    pub xs: Vec<u32>,
    pub wx: Vec<f32>,
    pub ys: Vec<u32>,
    pub wy: Vec<f32>,
    /// [`detiled`]: per column (row), the two cells reaching it ([`NO_CELL`] for none) by
    /// index, the first the leftmost (topmost), and their weights.
    pub cells_x: usize,
    pub cell_x: Vec<u32>,
    pub cell_wx: Vec<f32>,
    pub cell_y: Vec<u32>,
    pub cell_wy: Vec<f32>,
    /// Each cell's offset into the tile (x, y), cells row by row (`cells_x` a row).
    pub offsets: Vec<u32>,
    /// Colour grain's colourfulness.
    pub colorfulness: f32,
}

/// A simulated tile and what's measured on it.
struct Field {
    /// One plane (mono) or three (red, green, blue), `TILE`², mean 1, each with its
    /// reductions (2 × 2 means, down to [`MIN_LEVEL`] pixels square).
    tiles: Vec<Vec<Vec<f32>>>,
    /// Tile pixels per full-resolution pixel.
    resolution: f32,
    /// Width of the blur, full-resolution pixels.
    sigma: f32,
}

thread_local! {
    static FIELDS: RefCell<Vec<(Emulsion, Rc<Field>)>> = const { RefCell::new(Vec::new()) };
}

/// The tile for `e`, simulated or from the cache.
fn field(e: &Emulsion) -> Rc<Field> {
    FIELDS.with(|fields| {
        let mut fields = fields.borrow_mut();
        if let Some(at) = fields.iter().position(|(k, _)| k == e) {
            let entry = fields.remove(at);
            fields.insert(0, entry);
            return fields[0].1.clone();
        }
        let field = Rc::new(simulate_field(e));
        fields.insert(0, (*e, field.clone()));
        fields.truncate(CACHED);
        field
    })
}

fn simulate_field(e: &Emulsion) -> Field {
    let flat = vec![1.0f32; TILE * TILE];
    let tiles = (0..if e.color { 3 } else { 1 })
        .map(|c| {
            let mut plane = simulate(e, TILE, &flat, e.color.then_some(c));
            let mean = plane.iter().map(|&v| v as f64).sum::<f64>() / plane.len() as f64;
            if mean > 1e-12 {
                plane.iter_mut().for_each(|v| *v = (*v as f64 / mean) as f32);
            } else {
                plane.fill(1.0);
            }
            let mut levels = vec![plane];
            while levels.last().expect("one level").len() > MIN_LEVEL * MIN_LEVEL {
                levels.push(halve(levels.last().expect("one level")));
            }
            levels
        })
        .collect();
    let sigma = probe_sigma(e) / e.resolution;
    Field { tiles, resolution: e.resolution, sigma }
}

/// A square plane's 2 × 2 means.
fn halve(plane: &[f32]) -> Vec<f32> {
    let n = plane.len().isqrt();
    let m = n / 2;
    (0..m * m)
        .map(|i| {
            let (x, y) = (2 * (i % m), 2 * (i / m));
            0.25 * (plane[y * n + x] + plane[y * n + x + 1] + plane[(y + 1) * n + x] + plane[(y + 1) * n + x + 1])
        })
        .collect()
}

/// The width (sigma, tile pixels) of the simulation's response to an impulse: its
/// second moment around impulses spread on a small tile, against the same tile flat.
fn probe_sigma(e: &Emulsion) -> f32 {
    let n = PROBE;
    let flat = vec![1.0f32; n * n];
    let mut probe = flat.clone();
    let half = PROBE_STEP / 2;
    for y in (half..n).step_by(PROBE_STEP) {
        for x in (half..n).step_by(PROBE_STEP) {
            probe[y * n + x] = 1.5;
        }
    }
    let (mut moment, mut total) = (0.0f64, 0.0f64);
    for c in 0..if e.color { 3 } else { 1 } {
        let channel = e.color.then_some(c);
        let a = simulate(e, n, &flat, channel);
        let b = simulate(e, n, &probe, channel);
        for y in 0..n {
            for x in 0..n {
                let d = (b[y * n + x] - a[y * n + x]) as f64;
                let dx = (x % PROBE_STEP) as f64 - half as f64;
                let dy = (y % PROBE_STEP) as f64 - half as f64;
                moment += d * (dx * dx + dy * dy);
                total += d;
            }
        }
    }
    if total > 1e-12 { (moment / total / 2.0).max(0.0).sqrt() as f32 } else { 0.0 }
}

/// One crystal shape of a layer's bank.
struct Crystal {
    /// Offsets and the share of each pixel the crystal covers (summing to `area`).
    taps: Vec<(i32, i32, f32)>,
    area: f32,
    /// `Σ share² / area`: how much a print lowers the crystal's own mean light, per unit.
    self_share: f32,
    /// `P(N ≤ k)` of the crystals born at a pixel, × 2³².
    cdf: Vec<u32>,
}

impl Crystal {
    /// How many crystals a pixel whose draw is `u` gets.
    fn count(&self, u: u32) -> usize {
        self.cdf.iter().take_while(|&&c| u >= c).count()
    }
}

fn splitmix32(seed: u64) -> u32 {
    let r = (seed ^ (seed >> 33)).wrapping_mul(0x62a9_d9ed_7997_05f5);
    let r = (r ^ (r >> 28)).wrapping_mul(0xcb24_d0a5_c88c_35b3);
    (r >> 32) as u32
}

fn mix64(seed: u64) -> u64 {
    let r = (seed ^ (seed >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    let r = (r ^ (r >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    r ^ (r >> 31)
}

fn uniform(seed: u64) -> f32 {
    splitmix32(seed) as f32 * (1.0 / 4_294_967_296.0)
}

fn gaussian(a: u64, b: u64) -> f32 {
    let u1 = uniform(a).max(f32::MIN_POSITIVE);
    (-2.0 * u1.ln()).sqrt() * (2.0 * PI * uniform(b)).cos()
}

fn polygon_area(radius: f32, vertices: f32) -> f32 {
    0.5 * vertices * radius * radius * (2.0 * PI / vertices).sin()
}

/// A crystal's edge at `theta`: a polygon's polar envelope (Ansel's).
fn polygon_radius(theta: f32, radius: f32, vertices: f32, rotation: f32) -> f32 {
    radius * (PI / vertices).cos()
        / ((2.0 * (vertices * (theta + rotation)).cos().asin() + PI) / (2.0 * vertices)).cos()
}

/// The share of the pixel at `(dx, dy)` (a unit square around it) inside the crystal.
fn coverage(dx: i32, dy: i32, radius: f32, vertices: f32, rotation: f32) -> f32 {
    let inradius = radius * (PI / vertices).cos();
    let distance = (dx as f32).hypot(dy as f32);
    if distance + std::f32::consts::FRAC_1_SQRT_2 <= inradius {
        return 1.0;
    }
    if distance - std::f32::consts::FRAC_1_SQRT_2 >= radius {
        return 0.0;
    }
    let step = 1.0 / SUBSAMPLES as f32;
    let mut inside = 0;
    for sy in 0..SUBSAMPLES {
        let py = dy as f32 - 0.5 + (sy as f32 + 0.5) * step;
        for sx in 0..SUBSAMPLES {
            let px = dx as f32 - 0.5 + (sx as f32 + 0.5) * step;
            if px.hypot(py) <= polygon_radius(py.atan2(px), radius, vertices, rotation) {
                inside += 1;
            }
        }
    }
    inside as f32 / (SUBSAMPLES * SUBSAMPLES) as f32
}

/// A crystal's footprint, its shares scaled to sum to its exact area (Ansel's).
fn crystal(radius: f32, vertices: f32, rotation: f32, filling: f32) -> Option<Crystal> {
    let target = polygon_area(radius, vertices);
    if target.is_nan() || target <= 0.0 {
        return None;
    }
    let window = ((radius + 0.5).ceil() as i32).max(1);
    let mut taps = Vec::new();
    for y in -window..=window {
        for x in -window..=window {
            let a = coverage(x, y, radius, vertices, rotation);
            if a > 0.0 {
                taps.push((x, y, a));
            }
        }
    }
    let raster: f32 = taps.iter().map(|t| t.2).sum();
    if raster <= f32::EPSILON {
        // Smaller than a subsample: one tap with its whole area.
        taps = vec![(0, 0, target)];
    } else {
        taps.iter_mut().for_each(|t| t.2 *= target / raster);
    }
    taps.retain(|t| t.2 > f32::EPSILON);
    let area: f32 = taps.iter().map(|t| t.2).sum();
    if taps.is_empty() || area <= f32::EPSILON {
        return None;
    }
    let self_share = taps.iter().map(|t| t.2 * t.2).sum::<f32>() / area;
    // Germs per pixel so that `filling` of the surface is covered: 1 − f = e^(−λA).
    let intensity = -(1.0 - filling.clamp(0.0, 0.9999)).ln() / area;
    let mut cdf = Vec::new();
    let (mut p, mut sum) = ((-intensity as f64).exp(), 0.0f64);
    for k in 0..64 {
        sum += p;
        if sum >= 1.0 - 1e-9 {
            break;
        }
        cdf.push((sum * 4_294_967_296.0) as u32);
        p *= intensity as f64 / (k + 1) as f64;
    }
    Some(Crystal { taps, area, self_share, cdf })
}

/// One crystal of a layer's bank: its size, shape and orientation (Ansel's draws).
fn pick(e: &Emulsion, seed: u64) -> Crystal {
    let mean = e.size.max(1.0);
    for a in 0..8u64 {
        let vertices = (6.0 + 1.5 * gaussian(seed + 17 + a * 31, seed + 23 + a * 37)).clamp(3.0, 10.0);
        let rotation = 2.0 * PI * uniform(seed + 101 + a * 43);
        let log = mean.ln() + e.size_variation * gaussian(seed + 151 + a * 47, seed + 181 + a * 53);
        let size = log.exp().clamp(0.25, 3.0 * mean);
        if let Some(c) = crystal((0.5 * size * e.resolution).max(MIN_RADIUS), vertices, rotation, e.filling) {
            return c;
        }
    }
    crystal((0.5 * mean * e.resolution).max(MIN_RADIUS), 4.0, 0.0, e.filling).expect("a square has an area")
}

fn bank(e: &Emulsion, seed: u64) -> Vec<Crystal> {
    (0..BANK).map(|i| pick(e, seed ^ (i as u64 + 1).wrapping_mul(0xd134_2543_de82_ef95))).collect()
}

/// One plane of the stack on a wrapping tile of side `n` lit by `image`: the mono stack
/// (`channel` `None`), or a colour layer's (0 red, 1 green, 2 blue). Unnormalised.
fn simulate(e: &Emulsion, n: usize, image: &[f32], channel: Option<usize>) -> Vec<f32> {
    debug_assert!(n.is_power_of_two() && image.len() == n * n);
    let (mask, shift) = (n - 1, n.trailing_zeros());
    // Light goes through the blue-sensitive layers first, then green, then red.
    let blue = e.layers.div_ceil(3);
    let green = (e.layers + 1) / 3;
    let layers = match channel {
        None => e.layers,
        Some(2) => blue,
        Some(1) => green,
        Some(_) => e.layers - blue - green,
    };
    // A layer's share of the light for a crystal of the average area (Ansel's
    // normalisation, on the first banks of the mono stack).
    let sampled = e.layers.min(4);
    let average = (0..sampled).flat_map(|l| bank(e, SEED.wrapping_add(l as u64 * 4099))).map(|c| c.area).sum::<f32>()
        / (sampled * BANK) as f32;
    let share = e.capture / e.layers as f32 / average.max(f32::EPSILON);
    const SALT: [u64; 3] = [0xa24b_aed4_963e_e407, 0x9fb2_1c65_1e98_df25, 0xc13f_a9a9_02a6_328f];

    let mut result = vec![0.0f32; n * n];
    let mut remaining = image.to_vec();
    let mut before = vec![0.0f32; n * n];
    for layer in 0..layers {
        // Colour layers at the same depth share their bank (Ansel's seeds).
        let index = if channel.is_some() { layer + 1 } else { layer } as u64;
        let bank = bank(e, SEED.wrapping_add(index * 4099));
        let depth = (layer as u64 + 1).wrapping_mul(GOLDEN);
        before.copy_from_slice(&remaining);
        for y in 0..n {
            for x in 0..n {
                let i = (y << shift) | x;
                if before[i] <= 0.0 {
                    continue;
                }
                let shared = SEED ^ ((x as u64) << 32) ^ y as u64 ^ depth;
                let seed = match channel {
                    Some(c) if uniform(shared ^ SALT[c] ^ 0x4f1b_bcdc_6762_f96b) >= e.correlation => shared ^ SALT[c],
                    _ => shared,
                };
                let h = mix64(seed);
                let c = &bank[(h as usize) & (BANK - 1)];
                let count = c.count((h >> 32) as u32);
                if count == 0 {
                    continue;
                }
                let at = |dx: i32, dy: i32| {
                    ((((y as i32 + dy) as usize) & mask) << shift) | (((x as i32 + dx) as usize) & mask)
                };
                let (mut light, mut lit) = (0.0f32, 0.0f32);
                for &(dx, dy, a) in &c.taps {
                    let d = at(dx, dy);
                    light += before[d] * a;
                    lit += image[d] * a;
                }
                light /= c.area;
                let cap = lit * share;
                // Crystals born here print one after the other, each taking from the
                // light the previous ones left.
                let mut tone = 0.0;
                for _ in 0..count {
                    let t = light.min(cap);
                    if t <= 0.0 {
                        break;
                    }
                    tone += t;
                    light -= t * c.self_share;
                }
                if tone <= 0.0 {
                    continue;
                }
                for &(dx, dy, a) in &c.taps {
                    let d = at(dx, dy);
                    let printed = tone * a;
                    result[d] += printed;
                    remaining[d] = (remaining[d] - printed).max(0.0);
                }
            }
        }
    }
    result
}

/// Cells of the frame showing different parts of the tile, in tile pixels.
const CELL: usize = TILE / 2;
/// Half the width of the band over which neighbouring cells cross-fade, a fraction of a cell.
const BAND: f64 = 0.2;

/// The tile for a render at `scale` of the frame's pixels from `origin`, `w × h`, without
/// repeating: a grid of cells ([`CELL`]) on the frame, each showing the tile from a
/// random offset (hashed from its place) and cross-fading into its neighbours over
/// [`BAND`], keeping the grain's variance (`1 + Σ wᵢ (gᵢ − 1) / √Σ wᵢ²`, the copies being
/// independent). Repeated every [`TILE`], the grain showed a lattice on flat areas at
/// reduced sizes.
///
/// Reduced renders read the reduction of the tile with pixels at most as large as theirs
/// (box-averaging its pixels under each output pixel, as from the tile itself, give or
/// take a reduced pixel at the edges).
fn detiled(levels: &[Vec<f32>], resolution: f32, scale: f32, origin: (usize, usize), w: usize, h: usize) -> Vec<f32> {
    let (level, reduced) = tile_level(levels.len(), resolution, scale);
    let tile = &levels[level];
    let cell = cell_size(resolution, scale);
    let (xs, ys) = (cell_axis(origin.0, w, cell), cell_axis(origin.1, h, cell));
    let mut sum = vec![0.0f32; w * h];
    let mut squares = vec![0.0f32; w * h];
    for (ay, y0, y1, wy) in &ys {
        for (ax, x0, x1, wx) in &xs {
            let offset = cell_offset(*ax, *ay, level);
            let patch = sample(tile, reduced, scale, (origin.0 + x0, origin.1 + y0), x1 - x0, y1 - y0, offset);
            let pw = x1 - x0;
            for (j, &vy) in wy.iter().enumerate() {
                let row = (y0 + j) * w;
                for (i, &vx) in wx.iter().enumerate() {
                    let weight = vx * vy;
                    sum[row + x0 + i] += weight * (patch[j * pw + i] - 1.0);
                    squares[row + x0 + i] += weight * weight;
                }
            }
        }
    }
    sum.iter().zip(&squares).map(|(s, q)| (1.0 + s / q.max(1e-12).sqrt()).max(0.0)).collect()
}

/// The reduction of the tile a render at `scale` reads ([`detiled`]), and its tile
/// pixels per full-resolution pixel.
fn tile_level(levels: usize, resolution: f32, scale: f32) -> (usize, f32) {
    let step = resolution / scale;
    let level = if step >= 2.0 { (step.log2().floor() as usize).min(levels - 1) } else { 0 };
    (level, resolution / (1 << level) as f32)
}

/// Output pixels per cell ([`detiled`]).
fn cell_size(resolution: f32, scale: f32) -> f64 {
    CELL as f64 / resolution as f64 * scale as f64
}

/// The cells (anchors) reaching the output pixels `o..o + count` along an axis, each with
/// the pixels it reaches (`lo..hi`, from `o`) and its weights there.
type Anchors = Vec<(i64, usize, usize, Vec<f32>)>;

fn cell_axis(o: usize, count: usize, cell: f64) -> Anchors {
    let at = |i: usize| (o + i) as f64 + 0.5;
    let first = ((at(0) / cell) - 0.5 - BAND).floor() as i64;
    let last = ((at(count - 1) / cell) - 0.5 + BAND).floor() as i64 + 1;
    (first..=last)
        .filter_map(|a| {
            // Where anchor `a`'s weight isn't 0: its cell widened by the band.
            let lo = ((a as f64 - BAND) * cell - o as f64 - 0.5).ceil().max(0.0) as usize;
            let hi = (((a as f64 + 1.0 + BAND) * cell - o as f64 - 0.5).ceil().max(0.0) as usize).min(count);
            (lo < hi).then(|| {
                let weights = (lo..hi)
                    .map(|i| {
                        let d = (at(i) / cell - (a as f64 + 0.5)).abs();
                        ((0.5 + BAND - d) / (2.0 * BAND)).clamp(0.0, 1.0) as f32
                    })
                    .collect();
                (a, lo, hi, weights)
            })
        })
        .collect()
}

/// Where the cell at anchors `(ax, ay)` shows the tile from, in the reduction `level`'s pixels.
fn cell_offset(ax: i64, ay: i64, level: usize) -> (usize, usize) {
    let hash = mix64(SEED ^ (ax as u64).wrapping_mul(GOLDEN) ^ (ay as u64).wrapping_mul(0xd134_2543_de82_ef95));
    (((hash as usize) & (TILE - 1)) >> level, (((hash >> 32) as usize) & (TILE - 1)) >> level)
}

/// How many tile pixels [`sample`] reads under an output pixel, along an axis.
fn sample_taps(resolution: f32, scale: f32) -> usize {
    let step = resolution as f64 / scale as f64;
    if step == 1.0 { 1 } else { step.ceil() as usize + 1 }
}

/// [`sample`]'s tile pixels under the output pixels `o..o + count` along an axis: each
/// one's first (unwrapped, plus `shift`) and its `taps` weights.
fn sample_weights(resolution: f32, scale: f32, o: usize, count: usize, shift: usize) -> (Vec<usize>, Vec<f32>) {
    let step = resolution as f64 / scale as f64;
    let taps = sample_taps(resolution, scale);
    let mut starts = Vec::with_capacity(count);
    let mut weights = vec![0.0f32; count * taps];
    for i in 0..count {
        let a = (o + i) as f64 * step;
        let b = a + step;
        let start = a.floor();
        starts.push(start as usize + shift);
        for k in 0..taps {
            let cell = start + k as f64;
            let overlap = (b.min(cell + 1.0) - a.max(cell)).max(0.0);
            weights[i * taps + k] = (overlap / step) as f32;
        }
    }
    (starts, weights)
}

/// A tile (square, wrapping, `resolution` of its pixels per full-resolution pixel)
/// resampled for a render at `scale` of the frame's pixels from `origin`, `w × h`,
/// shifted by `offset` tile pixels: each output pixel the mean of the tile's pixels under
/// it, separably.
fn sample(
    tile: &[f32],
    resolution: f32,
    scale: f32,
    origin: (usize, usize),
    w: usize,
    h: usize,
    offset: (usize, usize),
) -> Vec<f32> {
    let n = tile.len().isqrt();
    let mask = n - 1;
    // Each output pixel's first tile pixel (unwrapped) and its weights, `taps` of them
    // (output pixels on whole tile pixels, at full size, read one).
    let taps = sample_taps(resolution, scale);
    let (xs, wx) = sample_weights(resolution, scale, origin.0, w, offset.0);
    let (ys, wy) = sample_weights(resolution, scale, origin.1, h, offset.1);
    // Rows of the tile the output reads, reduced horizontally.
    let mut rows: Vec<Option<Vec<f32>>> = vec![None; n];
    for (y, &start) in ys.iter().enumerate() {
        for k in 0..taps {
            if wy[y * taps + k] == 0.0 {
                continue;
            }
            let r = (start + k) & mask;
            if rows[r].is_none() {
                let row = &tile[r * n..(r + 1) * n];
                let reduced = (0..w)
                    .map(|x| (0..taps).map(|k| wx[x * taps + k] * row[(xs[x] + k) & mask]).sum::<f32>())
                    .collect();
                rows[r] = Some(reduced);
            }
        }
    }
    let mut out = vec![0.0f32; w * h];
    for (y, &start) in ys.iter().enumerate() {
        let line = &mut out[y * w..(y + 1) * w];
        for k in 0..taps {
            let weight = wy[y * taps + k];
            if weight == 0.0 {
                continue;
            }
            let row = rows[(start + k) & mask].as_ref().expect("reduced above");
            line.iter_mut().zip(row).for_each(|(o, v)| *o += weight * v);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn op(p: Grain) -> GrainOp {
        GrainOp::new(&p, 1.0)
    }

    fn stats(v: &[f32]) -> (f64, f64) {
        let n = v.len() as f64;
        let mean = v.iter().map(|&x| x as f64).sum::<f64>() / n;
        let var = v.iter().map(|&x| (x as f64 - mean).powi(2)).sum::<f64>() / n;
        (mean, var.sqrt())
    }

    #[test]
    fn keeps_a_flat_field_on_average() {
        for mode in [GrainMode::Mono, GrainMode::Color] {
            let g = op(Grain { mode, ..Grain::default() });
            let mut img = Image::new(256, 256);
            img.pixels.fill([0.2, 0.3, 0.4]);
            g.apply(&mut img, (100, 37));
            for c in 0..3 {
                let (mean, sd) = stats(&img.pixels.iter().map(|p| p[c]).collect::<Vec<_>>());
                let expected = [0.2, 0.3, 0.4][c];
                assert!((mean / expected - 1.0).abs() < 0.03, "{mode:?} {c}: {mean}");
                assert!(sd / mean > 0.1, "{mode:?} {c}: grainy");
            }
        }
    }

    #[test]
    fn is_proportional_to_the_light() {
        let g = op(Grain::default());
        let mut a = Image::new(64, 64);
        a.pixels.iter_mut().enumerate().for_each(|(i, p)| *p = [(i % 7) as f32 * 0.1 + 0.05; 3]);
        let mut b = a.clone();
        b.pixels.iter_mut().for_each(|p| *p = p.map(|c| c * 4.0));
        g.apply(&mut a, (0, 0));
        g.apply(&mut b, (0, 0));
        for (p, q) in a.pixels.iter().zip(&b.pixels) {
            assert!((q[0] - 4.0 * p[0]).abs() <= 1e-5 * q[0].abs().max(1.0));
        }
    }

    #[test]
    fn mono_keeps_colours() {
        let g = op(Grain::default());
        let mut img = Image::new(32, 32);
        img.pixels.fill([0.1, 0.2, 0.4]);
        g.apply(&mut img, (5, 9));
        // (Some pixels catch no light at all.)
        for p in img.pixels.iter().filter(|p| p[0] > 0.0) {
            assert!((p[1] / p[0] - 2.0).abs() < 1e-4 && (p[2] / p[0] - 4.0).abs() < 1e-4);
        }
    }

    #[test]
    fn colorfulness_zero_is_grey_grain() {
        let g = op(Grain { mode: GrainMode::Color, colorfulness: 0.0, ..Grain::default() });
        let mut img = Image::new(32, 32);
        img.pixels.fill([0.3; 3]);
        g.apply(&mut img, (0, 0));
        for p in &img.pixels {
            assert!((p[0] - p[1]).abs() < 1e-5 && (p[1] - p[2]).abs() < 1e-5);
        }
    }

    #[test]
    fn regions_match_the_whole() {
        for scale in [1.0, 0.37] {
            let g = GrainOp::new(&Grain::default(), scale);
            let mut whole = Image::new(200, 150);
            whole.pixels.fill([0.5; 3]);
            let mut region = Image::new(60, 40);
            region.pixels.fill([0.5; 3]);
            g.apply(&mut whole, (0, 0));
            g.apply(&mut region, (70, 90));
            for y in 0..40 {
                for x in 0..60 {
                    let (a, b) = (whole.get(70 + x, 90 + y)[0], region.get(x, y)[0]);
                    assert!((a - b).abs() < 1e-5, "{scale}: ({x}, {y}) {a} {b}");
                }
            }
        }
    }

    #[test]
    fn the_tile_does_not_repeat() {
        // Frame pixels a tile apart get different grain.
        let g = op(Grain::default());
        let mut a = Image::new(16, 16);
        a.pixels.fill([0.5; 3]);
        let mut b = a.clone();
        g.apply(&mut a, (3, 4));
        g.apply(&mut b, (3 + TILE, 4 + 2 * TILE));
        let same = a.pixels.iter().zip(&b.pixels).filter(|(p, q)| (p[0] - q[0]).abs() < 1e-3).count();
        assert!(same < 16, "{same}");
    }

    #[test]
    fn reduced_renders_average_the_full_size_grain() {
        let full = op(Grain::default());
        let mut a = Image::new(128, 128);
        a.pixels.fill([0.5; 3]);
        full.apply(&mut a, (0, 0));
        let half = GrainOp::new(&Grain::default(), 0.5);
        let mut b = Image::new(64, 64);
        b.pixels.fill([0.5; 3]);
        half.apply(&mut b, (0, 0));
        // The full size averaged 2 × 2 and the half size differ by the blur only.
        let (_, sd_full) = stats(&a.pixels.iter().map(|p| p[0]).collect::<Vec<_>>());
        let binned: Vec<f32> = (0..64 * 64)
            .map(|i| {
                let (x, y) = (2 * (i % 64), 2 * (i / 64));
                (a.get(x, y)[0] + a.get(x + 1, y)[0] + a.get(x, y + 1)[0] + a.get(x + 1, y + 1)[0]) / 4.0
            })
            .collect();
        let (_, sd_binned) = stats(&binned);
        let (_, sd_half) = stats(&b.pixels.iter().map(|p| p[0]).collect::<Vec<_>>());
        assert!(sd_binned < sd_full);
        assert!((sd_half / sd_binned - 1.0).abs() < 0.1, "{sd_half} {sd_binned}");
    }

    #[test]
    fn grain_relative_to_the_output_is_the_same_at_every_scale() {
        let p = Grain { relative_to: GrainRelativeTo::Output, ..Grain::default() };
        let render = |scale: f32| {
            let mut img = Image::new(96, 96);
            img.pixels.fill([0.5; 3]);
            GrainOp::new(&p, scale).apply(&mut img, (40, 30));
            img.pixels
        };
        assert_eq!(render(1.0), render(0.25));
        // And its reach doesn't shrink with the scale.
        assert_eq!(GrainOp::new(&p, 0.25).reach(), GrainOp::new(&p, 1.0).reach());
    }

    #[test]
    fn large_grain_is_simulated_coarser() {
        let g = op(Grain { size: 18.0, ..Grain::default() });
        assert!((g.emulsion.resolution - MAX_SIZE / 18.0).abs() < 1e-6);
        let mut img = Image::new(64, 64);
        img.pixels.fill([0.5; 3]);
        g.apply(&mut img, (0, 0));
        let (mean, sd) = stats(&img.pixels.iter().map(|p| p[0]).collect::<Vec<_>>());
        assert!(sd / mean > 0.05);
    }
}
