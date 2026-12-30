//! Masks (roadmap 4.5): where a module instance applies, 0 … 1 per pixel. The
//! instance's output is blended with its input by that amount, in the mask's blend
//! mode (`crate::ops::blend`).
//!
//! A mask ([`params::Mask`]) is a list of parts (roadmap 4.22), each combined with what
//! the parts before it give (union, intersection, difference, exclusion), after its own
//! invert and opacity; then the whole is feathered, inverted if asked and scaled by its
//! opacity. Parts are of two sorts:
//!
//! * **Placed**: shapes of the recipe (`crate::shapes`) and ranges of the photo's depth
//!   (`crate::depth`, roadmap 4.23), both in the sensor frame, so they are rasterised
//!   there (at the render's scale) and resampled through the geometry stage like the
//!   image; and other instances' masks (raster parts, roadmap 4.15). That depends only
//!   on the parts and the geometry, so the developer caches it with the spatial stages
//!   ([`MaskPlane`]) and point renders read it per pixel.
//! * **Ranges**: smooth ranges of luminance, saturation, hue and each RGB channel,
//!   measured on the module's input pixel by pixel ([`MaskStage`]).
//!
//! A mask **splits** (`params::Mask::splits`) when it is its placed parts (combined in
//! order, [`Drawn`]) times its ranges: every part after the first range intersects, and
//! the point pass can evaluate its ranges. Every mask made before 4.22 does. Its drawn
//! plane is cached per instance and its ranges run in the fused point pass, on the GPU
//! too. Any other mask with ranges (a union of a luminance and a hue range, a shape
//! taken away after a range…) is computed whole, as a mask feathered: its leading placed
//! parts make one plane and every later placed part one of its own ([`Drawn::segments`],
//! planes named by [`segment_id`]), combined with its ranges in order on the module's
//! input ([`Selection`]), on the CPU.
//!
//! The feather is a blur, or an edge-aware guided filter (He et al.) steered by the log
//! luminance of the image under the mask. It needs neighbours, so:
//!
//! * a mask without ranges feathers its drawn part, guided by the geometry stage, and
//!   its plane is cached with the drawn part's; the ranges (none), invert and opacity
//!   stay in the fused point pass;
//! * a mask with ranges and a feather, or one that doesn't split
//!   ([`params::Mask::feathers_whole`]), is computed whole by the developer, on the
//!   module's input: for a point module, the spatial image through the point modules
//!   before it. Its plane is the mask itself, keyed by those modules, so editing them
//!   (or the ranges) re-renders like a spatial edit.
//!
//! Then the mask is inverted if asked, and scaled by its opacity, per pixel.
//!
//! A raster part is another instance's mask as that instance applies it, already in the
//! output frame. A drawn plane with one can't be combined on the sensor: its leading
//! placed parts are (as usual), the parts after the first raster one are resampled each
//! on its own, and all are combined in the output frame ([`RasterParts`]) once the
//! sources' masks are known: in the detail pass for a spatial instance, with the point
//! modules' masks for a point one. Then it's feathered like any drawn part. Sources are
//! only found earlier in the pipeline.
//!
//! A creative LUT's mask (after filmic) is measured on filmic's input, scene-referred,
//! so that its ranges mean what they do for the other modules.
//!
//! Deviation from Ansel's masks: saturation and hue are measured in CIE 1976 u′v′
//! (exposure-invariant and cheap) rather than JzAzBz.

use serde::Serialize;

use super::filters;
use super::lut::{BitsLut, CEILING, FINE, FLOOR, log2_fast};
use crate::color::{self, MIDDLE_GREY, luminance};
use crate::image::{Image, Region, Rgb};
use crate::maps::{self, MapFingerprints, MapKind, PhotoMap, PhotoMaps};
use crate::params::{self, EditParams, MaskOp, MaskPart, ModuleInstance, ModuleKind, PartKind};
use crate::shapes::Shape;

/// Below this saturation (`s_uv`), hues fade out: greys have none.
const NEUTRAL_SATURATION: f32 = 0.1;

/// The guided filter's regularisation, in EV²: edges with less contrast than about
/// 0.1 EV are smoothed over.
const GUIDED_EPS: f32 = 0.01;

/// A drawn part's alpha over a render: the [`DrawnPlane`]s of the developer's spatial
/// image, by instance id, in the same pixels as that image.
#[derive(Clone, Debug)]
pub struct MaskPlane {
    pub id: String,
    /// Row-major, 0 … 1.
    pub alpha: Vec<f32>,
}

impl MaskPlane {
    /// Rows `y0..y1` of a plane `width` pixels wide.
    pub fn rows(&self, width: usize, y0: usize, y1: usize) -> MaskPlane {
        MaskPlane { id: self.id.clone(), alpha: self.alpha[y0 * width..y1 * width].to_vec() }
    }

    /// `region` of a plane `width` pixels wide.
    pub fn crop(&self, width: usize, region: Region) -> MaskPlane {
        let alpha = (region.y..region.bottom())
            .flat_map(|y| &self.alpha[y * width + region.x..y * width + region.right()])
            .copied()
            .collect();
        MaskPlane { id: self.id.clone(), alpha }
    }
}

/// The instance's mask, if it has one that does anything.
pub fn active(m: &ModuleInstance) -> Option<&params::Mask> {
    m.mask.as_ref().filter(|mask| m.module.kind().maskable() && !mask.is_identity())
}

/// A placed part of a mask (a shape, a range of a photo map, another instance's mask), resolved:
/// what a drawn part's plane is built from (and keyed by).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Placed {
    pub kind: PlacedKind,
    /// How it combines with the parts before it (ignored for the first one).
    pub op: MaskOp,
    pub invert: bool,
    /// 0 … 1.
    pub opacity: f32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub enum PlacedKind {
    Shape(Shape),
    /// A range of the photo's depth or sky map.
    Map(MapRange),
    /// The mask of the instance with this id (see `params::PartKind::Raster`).
    Raster(String),
}

impl Placed {
    /// `b` inverted if asked, times the opacity.
    #[inline]
    fn alpha(&self, b: f32) -> f32 {
        (if self.invert { 1.0 - b } else { b }) * self.opacity
    }

    fn is_raster(&self) -> bool {
        matches!(self.kind, PlacedKind::Raster(_))
    }
}

/// The drawn part of a mask, resolved: its placed parts, combined in order (the first
/// one as it is), then feathered.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Drawn {
    pub parts: Vec<Placed>,
    /// Full-resolution pixels.
    pub feather: f32,
    pub edge_aware: bool,
}

/// A mask's range of a photo map (depth, sky), and which map it reads.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct MapRange {
    pub kind: MapKind,
    pub range: [f32; 4],
    /// The map's [`PhotoMap::fingerprint`], 0 while there's none (the range then selects
    /// everything): part of every key that holds the drawn part.
    pub map: u64,
}

/// The id of a mask's `k`th drawn plane ([`Drawn::segments`]): the instance's own id for
/// the first one.
pub fn segment_id(id: &str, k: usize) -> String {
    if k == 0 { id.to_owned() } else { format!("{id}#{k}") }
}

/// Whether `plane` is one of the drawn planes of instance `id` ([`segment_id`]).
pub fn is_segment_of(plane: &str, id: &str) -> bool {
    plane == id || plane.strip_prefix(id).and_then(|s| s.strip_prefix('#')).is_some_and(|k| k.parse::<usize>().is_ok())
}

impl Drawn {
    /// The drawn planes of `mask` with the recipe's shapes. A mask that splits
    /// (`params::Mask::splits`) has at most one, every placed part combined (its ranges
    /// multiply it in the point pass), or none without placed parts (it is then 1
    /// everywhere). Any other is combined with its ranges in order
    /// ([`Selection`]): its leading placed parts make one plane, and every placed part
    /// after a range one of its own (combined as it is, its invert and opacity in it).
    /// Missing shapes are skipped. A mask feathered whole leaves its drawn planes as drawn
    /// (the feather comes after the ranges). Map ranges read no map: see
    /// [`with_maps`](Self::with_maps).
    pub fn segments(params: &EditParams, mask: &params::Mask) -> Vec<Drawn> {
        let feather = if mask.feathers_whole() { 0.0 } else { mask.feather.max(0.0) };
        let drawn = |parts: Vec<Placed>| Drawn { parts, feather, edge_aware: mask.edge_aware };
        let placed = |p: &MaskPart, op: MaskOp| {
            let kind = match &p.kind {
                PartKind::Shape { shape } => PlacedKind::Shape(params.shapes.get(shape)?.clone()),
                PartKind::Depth { .. } | PartKind::Sky { .. } => {
                    let (kind, range) = p.kind.map_range()?;
                    PlacedKind::Map(MapRange { kind, range, map: 0 })
                }
                PartKind::Raster { source } => PlacedKind::Raster(source.clone()),
                _ => return None,
            };
            Some(Placed { kind, op, invert: p.invert, opacity: p.opacity() })
        };
        if mask.splits() {
            let parts: Vec<_> = mask.parts.iter().filter_map(|p| placed(p, p.op)).collect();
            return if parts.is_empty() { Vec::new() } else { vec![drawn(parts)] };
        }
        let first = mask.parts.iter().position(|p| p.kind.is_range()).unwrap_or(mask.parts.len());
        let mut segments = Vec::new();
        if first > 0 {
            segments.push(drawn(mask.parts[..first].iter().filter_map(|p| placed(p, p.op)).collect()));
        }
        for p in mask.parts[first..].iter().filter(|p| !p.kind.is_range()) {
            segments.push(drawn(placed(p, MaskOp::Union).into_iter().collect()));
        }
        segments
    }

    /// The first of [`segments`](Self::segments), for a mask that splits.
    pub fn of(params: &EditParams, mask: &params::Mask) -> Option<Drawn> {
        Self::segments(params, mask).into_iter().next()
    }

    /// The same reading the photo maps whose fingerprints are `maps` (0: none).
    pub fn with_maps(mut self, maps: MapFingerprints) -> Self {
        for p in &mut self.parts {
            if let PlacedKind::Map(m) = &mut p.kind {
                m.map = maps.of(m.kind);
            }
        }
        self
    }

    /// How far the feathering reads around each pixel, in output pixels at `scale`.
    pub fn margin(&self, scale: f32) -> usize {
        feather_margin(self.feather, self.edge_aware, scale)
    }

    /// Whether it has raster parts (other instances' masks).
    pub fn has_raster(&self) -> bool {
        self.parts.iter().any(Placed::is_raster)
    }

    /// The instances whose masks its raster parts are.
    pub fn sources(&self) -> impl Iterator<Item = &str> {
        self.parts.iter().filter_map(|p| match &p.kind {
            PlacedKind::Raster(source) => Some(source.as_str()),
            _ => None,
        })
    }
}

/// A drawn part with raster parts, over a render's pixels, before the sources' masks are
/// known: its parts in order, with how each combines (the first one as it is).
#[derive(Clone, Debug)]
pub struct RasterParts {
    pub pieces: Vec<(Piece, MaskOp)>,
}

#[derive(Clone, Debug)]
pub enum Piece {
    /// Placed parts in the output frame (the leading ones combined, later ones one each,
    /// with their invert and opacity), unfeathered.
    Plane(Vec<f32>),
    /// A raster part.
    Raster { source: String, invert: bool, opacity: f32 },
}

/// A raster source's mask over a render, as its instance applies it: `None` when it has
/// none (1 everywhere).
pub type SourceMask = Option<Vec<f32>>;

impl RasterParts {
    /// The parts of `drawn` over `len` pixels: `plane(parts)` gives placed parts
    /// combined, in the output frame.
    pub fn new(drawn: &Drawn, mut plane: impl FnMut(&Drawn) -> Vec<f32>) -> Self {
        let lead = drawn.parts.iter().take_while(|p| !p.is_raster()).count();
        let mut pieces = Vec::new();
        let alone = |parts: Vec<Placed>| Drawn { parts, ..drawn.clone() };
        if lead > 0 {
            pieces.push((Piece::Plane(plane(&alone(drawn.parts[..lead].to_vec()))), MaskOp::Union));
        }
        for p in &drawn.parts[lead..] {
            let op = if pieces.is_empty() { MaskOp::Union } else { p.op };
            let piece = match &p.kind {
                PlacedKind::Raster(source) => {
                    Piece::Raster { source: source.clone(), invert: p.invert, opacity: p.opacity }
                }
                _ => Piece::Plane(plane(&alone(vec![Placed { op: MaskOp::Union, ..p.clone() }]))),
            };
            pieces.push((piece, op));
        }
        Self { pieces }
    }

    /// The combined part over `len` pixels, unfeathered. `source(id)` is the mask of
    /// instance `id` if it's a source this part may read (`None`: 0 everywhere).
    pub fn combine<'a>(&self, len: usize, source: impl Fn(&str) -> Option<&'a SourceMask>) -> Vec<f32> {
        let mut acc = vec![0.0f32; len];
        for (piece, op) in &self.pieces {
            match piece {
                Piece::Plane(b) => acc.iter_mut().zip(b).for_each(|(a, b)| *a = op.apply(*a, *b)),
                Piece::Raster { source: id, invert, opacity } => {
                    let alpha = |m: f32| (if *invert { 1.0 - m } else { m }) * opacity;
                    match source(id) {
                        Some(Some(m)) => acc.iter_mut().zip(m).for_each(|(a, m)| *a = op.apply(*a, alpha(*m))),
                        Some(None) => {
                            let b = alpha(1.0);
                            acc.iter_mut().for_each(|a| *a = op.apply(*a, b));
                        }
                        None => {
                            let b = alpha(0.0);
                            acc.iter_mut().for_each(|a| *a = op.apply(*a, b));
                        }
                    }
                }
            }
        }
        acc
    }
}

/// Box radius of the guided filter, or Gaussian sigma, in output pixels at `scale`; 0
/// for no feathering. Either spreads an edge over about the feather's width.
fn spread(feather: f32, scale: f32) -> f32 {
    let s = feather.max(0.0) * scale / 2.0;
    if s < 0.25 { 0.0 } else { s }
}

/// How far a feather (full-resolution pixels) reads around each pixel, in output pixels at `scale`.
pub fn feather_margin(feather: f32, edge_aware: bool, scale: f32) -> usize {
    let s = spread(feather, scale);
    if s == 0.0 {
        0
    } else if edge_aware {
        // Two box filters, each of radius ⌈s⌉.
        2 * (s.ceil() as usize)
    } else {
        filters::reach(s)
    }
}

/// The drawn planes of the recipe's enabled, masked instances ([`Drawn::segments`]), by
/// [`segment_id`], in pipeline order
/// (but multiple exposure's, made on the base: `crate::ops::multiple_exposure`), their
/// map ranges reading the maps whose fingerprints are `maps` (0: none).
pub fn drawn_masks(params: &EditParams, maps: MapFingerprints) -> Vec<(String, Drawn)> {
    params
        .modules
        .iter()
        .filter(|m| m.enabled && m.module.kind() != ModuleKind::MultipleExposure)
        .flat_map(|m| {
            let segments = active(m).map(|mask| Drawn::segments(params, mask)).unwrap_or_default();
            segments.into_iter().enumerate().map(|(k, d)| (segment_id(&m.id, k), d.with_maps(maps)))
        })
        .collect()
}

/// Where a drawn mask is rasterised: the sensor frame at the render's scale, so that
/// whole and region renders at the same size get the same pixels.
pub fn raster_frame(sensor: (usize, usize), scale: f32) -> (usize, usize) {
    let side = |v: usize| ((v as f32 * scale).ceil() as usize).max(1);
    (side(sensor.0), side(sensor.1))
}

/// The combined alpha of `drawn`'s placed parts in a `frame`-sized raster, map ranges
/// read on `maps` (without its map, a range selects everything),
/// over the part of `clip` where any may be non-zero: `(region, alpha)`, or `None` if
/// that is empty. Raster parts are left out: see [`RasterParts`].
pub fn rasterize(drawn: &Drawn, frame: (usize, usize), clip: Region, maps: &PhotoMaps) -> Option<(Region, Vec<f32>)> {
    let parts: Vec<&Placed> = drawn.parts.iter().filter(|p| !p.is_raster()).collect();
    if parts.is_empty() {
        return None;
    }
    // Intersections and differences only take away: the result is within the shapes'
    // bounds, unless a part that adds (the first, a union or an exclusion) is non-zero
    // outside them (inverted, or a map range).
    let adds = |i: usize, p: &Placed| i == 0 || matches!(p.op, MaskOp::Union | MaskOp::Exclusion);
    let unbounded =
        parts.iter().enumerate().any(|(i, p)| adds(i, p) && (p.invert || matches!(p.kind, PlacedKind::Map(_))));
    let region = if unbounded {
        clip.intersect(&Region::full(frame.0, frame.1))?
    } else {
        parts
            .iter()
            .filter_map(|p| match &p.kind {
                PlacedKind::Shape(s) => s.bounds(frame),
                _ => None,
            })
            .reduce(|a, b| a.union(&b))?
            .intersect(&clip)?
    };
    let mut acc = vec![0.0f32; region.width * region.height];
    for (i, p) in parts.iter().enumerate() {
        let op = if i == 0 { MaskOp::Union } else { p.op };
        match &p.kind {
            PlacedKind::Shape(shape) => {
                let raster = shape.rasterize_in(frame, region);
                // The shape's alpha at each pixel of `region` (0 outside its raster).
                let b_at = |x: usize, y: usize| match &raster {
                    Some(r) if x >= r.region.x && y >= r.region.y && x < r.region.right() && y < r.region.bottom() => {
                        r.at(x, y)
                    }
                    _ => 0.0,
                };
                // Union, difference and exclusion leave `a` alone where the part is 0.
                let visit = if op == MaskOp::Intersection || p.invert {
                    Some(region)
                } else {
                    raster.as_ref().map(|r| r.region)
                };
                let Some(visit) = visit else { continue };
                let plain = !p.invert && p.opacity >= 1.0;
                for y in visit.y..visit.bottom() {
                    for x in visit.x..visit.right() {
                        let k = (y - region.y) * region.width + (x - region.x);
                        let b = b_at(x, y);
                        acc[k] = op.apply(acc[k], if plain { b } else { p.alpha(b) });
                    }
                }
            }
            PlacedKind::Map(m) => match maps.get(m.kind) {
                Some(map) => {
                    let skip_zero = matches!(op, MaskOp::Intersection | MaskOp::Difference);
                    for_map(&mut acc, region, frame, map, |a, v| {
                        if !(skip_zero && *a == 0.0) {
                            *a = op.apply(*a, p.alpha(maps::range_alpha(m.range, v)));
                        }
                    });
                }
                // Without the map, the range selects everything (invert and opacity aside).
                None => acc.iter_mut().for_each(|a| *a = op.apply(*a, 1.0)),
            },
            PlacedKind::Raster(_) => unreachable!("left out"),
        }
    }
    Some((region, acc))
}

/// The values of `map` (0 … 1) at each pixel of `clip` in a `frame`-sized raster of the
/// sensor frame: `(region, values)`, or `None` if `clip` is outside it.
pub fn map_raster(map: &PhotoMap, frame: (usize, usize), clip: Region) -> Option<(Region, Vec<f32>)> {
    let region = clip.intersect(&Region::full(frame.0, frame.1))?;
    let mut values = vec![1.0f32; region.width * region.height];
    for_map(&mut values, region, frame, map, |v, d| *v = d);
    Some((region, values))
}

/// `f(value, v)` for each value of `acc` (over `region` of a `frame`-sized raster of the
/// sensor frame) with the value `v` of `map` at its pixel's centre.
fn for_map(acc: &mut [f32], region: Region, frame: (usize, usize), map: &PhotoMap, f: impl Fn(&mut f32, f32)) {
    let (fw, fh) = (frame.0 as f32, frame.1 as f32);
    for (row, line) in acc.chunks_exact_mut(region.width).enumerate() {
        let v = (region.y + row) as f32 + 0.5;
        for (col, a) in line.iter_mut().enumerate() {
            let u = (region.x + col) as f32 + 0.5;
            f(a, map.at(u / fw, v / fh));
        }
    }
}

/// Feather a mask's `plane` by `feather` full-resolution pixels (the plane is the same
/// size as `guide`, which steers edge-aware feathering), at `scale` (output pixels per
/// full-resolution pixel), and clamp it to 0 … 1.
pub fn feather(plane: &mut [f32], guide: &Image, feather: f32, edge_aware: bool, scale: f32) {
    let guide_values = || guide_values(guide);
    feather_with(plane, (guide.width, guide.height), guide_values, feather, edge_aware, scale);
}

/// [`feather`] with the guide given as [`guide_values`] (asked for only when feathering
/// is edge-aware), of a plane `size` big.
pub fn feather_with(
    plane: &mut [f32],
    size: (usize, usize),
    guide: impl FnOnce() -> Vec<f32>,
    feather: f32,
    edge_aware: bool,
    scale: f32,
) {
    let (w, h) = size;
    debug_assert_eq!(plane.len(), w * h);
    let s = spread(feather, scale);
    if s > 0.0 && w > 0 && h > 0 {
        if edge_aware {
            let i = guide();
            debug_assert_eq!(i.len(), w * h);
            guided_filter(plane, &i, w, h, s.ceil() as usize);
        } else {
            filters::blur_plane(plane, w, h, s);
        }
    }
    plane.iter_mut().for_each(|a| *a = a.clamp(0.0, 1.0));
}

/// Whether feathering by `feather` at `scale` reads a guide ([`guide_values`]).
pub fn feather_reads_guide(feather: f32, edge_aware: bool, scale: f32) -> bool {
    edge_aware && spread(feather, scale) > 0.0
}

/// What edge-aware feathering follows: the log luminance of each pixel, centred on
/// middle grey (which keeps the squares small for f32), from below a floor:
/// `log2_fast(max(luminance, floor)) - grey`, with `(floor, grey)` these (the GPU's too).
pub fn guide_constants() -> (f32, f32) {
    (MIDDLE_GREY * (-12.0f32).exp2(), MIDDLE_GREY.log2())
}

/// The guide of [`guide_constants`] for each pixel of `guide`.
pub fn guide_values(guide: &Image) -> Vec<f32> {
    let (floor, grey) = guide_constants();
    guide.pixels.iter().map(|px| log2_fast(luminance(*px).max(floor)) - grey).collect()
}

/// He et al.'s guided filter of `p` (in place) by `i` (the guide's [`guide_values`]),
/// with box windows of radius `r`: the output is locally an affine function of the
/// guide, so it follows the image's edges and is smooth elsewhere.
fn guided_filter(p: &mut [f32], i: &[f32], w: usize, h: usize, r: usize) {
    let mean_i = box_mean(i, w, h, r);
    let mean_p = box_mean(p, w, h, r);
    let corr_ii = box_mean(&i.iter().map(|v| v * v).collect::<Vec<_>>(), w, h, r);
    let corr_ip = box_mean(&i.iter().zip(p.iter()).map(|(a, b)| a * b).collect::<Vec<_>>(), w, h, r);
    let mut a = vec![0.0f32; w * h];
    let mut b = vec![0.0f32; w * h];
    for k in 0..w * h {
        let var = (corr_ii[k] - mean_i[k] * mean_i[k]).max(0.0);
        let cov = corr_ip[k] - mean_i[k] * mean_p[k];
        a[k] = cov / (var + GUIDED_EPS);
        b[k] = mean_p[k] - a[k] * mean_i[k];
    }
    let (mean_a, mean_b) = (box_mean(&a, w, h, r), box_mean(&b, w, h, r));
    for k in 0..w * h {
        p[k] = mean_a[k] * i[k] + mean_b[k];
    }
}

/// The mean of `v` over the window of radius `r` around each pixel, clipped to the
/// image. Sums are kept in f64, and both passes go along rows (cache friendly).
fn box_mean(v: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    // Horizontal: prefix sums along each row.
    let mut rows = vec![0.0f32; w * h];
    let mut line = vec![0.0f64; w + 1];
    for (src, dst) in v.chunks_exact(w).zip(rows.chunks_exact_mut(w)) {
        for x in 0..w {
            line[x + 1] = line[x] + src[x] as f64;
        }
        for (x, d) in dst.iter_mut().enumerate() {
            let (lo, hi) = (x.saturating_sub(r), (x + r + 1).min(w));
            *d = ((line[hi] - line[lo]) / (hi - lo) as f64) as f32;
        }
    }
    // Vertical: a running sum per column over a window of rows.
    let mut out = vec![0.0f32; w * h];
    let mut acc = vec![0.0f64; w];
    let row = |y: usize| &rows[y * w..(y + 1) * w];
    for y in 0..r.min(h) {
        acc.iter_mut().zip(row(y)).for_each(|(a, v)| *a += *v as f64);
    }
    for y in 0..h {
        if y + r < h {
            acc.iter_mut().zip(row(y + r)).for_each(|(a, v)| *a += *v as f64);
        }
        if y > r {
            acc.iter_mut().zip(row(y - r - 1)).for_each(|(a, v)| *a -= *v as f64);
        }
        let n = ((y + r + 1).min(h) - y.saturating_sub(r)) as f64;
        out[y * w..(y + 1) * w].iter_mut().zip(&acc).for_each(|(o, a)| *o = (*a / n) as f32);
    }
    out
}

/// A feathered range `[a, b, c, d]`, made non-decreasing.
#[derive(Clone, Copy, Debug)]
struct Range([f32; 4]);

impl Range {
    fn new([a, b, c, d]: [f32; 4]) -> Self {
        let b = b.max(a);
        let c = c.max(b);
        Range([a, b, c, d.max(c)])
    }

    /// Hue ranges wrap around: positions are taken in degrees from `a`.
    fn hue([a, b, c, d]: [f32; 4]) -> Self {
        let from = |v: f32| (v - a).rem_euclid(360.0);
        let r = Range::new([0.0, from(b), from(c), from(d)]);
        Range([a, r.0[1], r.0[2], r.0[3]])
    }

    #[inline]
    fn eval(&self, x: f32) -> f32 {
        let [a, b, c, d] = self.0;
        let t = if x < a || x > d {
            return 0.0;
        } else if x < b {
            (x - a) / (b - a)
        } else if x <= c {
            return 1.0;
        } else {
            (d - x) / (d - c)
        };
        t * t * (3.0 - 2.0 * t)
    }

    #[inline]
    fn eval_hue(&self, degrees: f32) -> f32 {
        let a = self.0[0];
        let x = (degrees - a).rem_euclid(360.0);
        Range([0.0, self.0[1], self.0[2], self.0[3]]).eval(x)
    }
}

/// Entries of the hue table, over the diamond angle (0 … 4).
const HUE_LUT: usize = 4096;

/// A monotonic stand-in for the angle of `(x, y)`, 0 … 4 (a quarter turn per unit),
/// without a trigonometric function: where the direction meets the diamond |x| + |y| = 1.
#[inline]
fn diamond_angle(y: f32, x: f32) -> f32 {
    let t = y / (x.abs() + y.abs());
    match (x >= 0.0, y >= 0.0) {
        (true, true) => t,
        (false, _) => 2.0 - t,
        (true, false) => 4.0 + t,
    }
}

/// The angle in degrees of the diamond angle `d` (inverse of [`diamond_angle`]).
fn diamond_to_degrees(d: f32) -> f32 {
    let (x, y) = if d < 1.0 {
        (1.0 - d, d)
    } else if d < 2.0 {
        (1.0 - d, 2.0 - d)
    } else if d < 3.0 {
        (1.0 - (4.0 - d), 2.0 - d)
    } else {
        (d - 3.0, d - 4.0)
    };
    atan2_degrees(y, x)
}

/// A mask's per-pixel part, compiled: the parametric ranges, invert and opacity.
pub struct MaskStage {
    luminance: Option<BitsLut<f32>>,
    /// Red, green and blue, each indexed by the channel's value.
    channels: [Option<BitsLut<f32>>; 3],
    saturation: Option<Range>,
    /// The hue range over the diamond angle of the pixel's direction from white in u′v′.
    hue: Option<Box<[f32; HUE_LUT + 1]>>,
    /// Rows giving `13·(u′ − u′white)·D`, `13·(v′ − v′white)·D` and `D = X + 15Y + 3Z`
    /// from linear Rec.2020.
    uv: [[f32; 3]; 3],
    invert: bool,
    opacity: f32,
    /// Its plane is the whole mask (before invert and opacity): it is feathered whole.
    complete: bool,
    /// Whether it reads a plane (its drawn part, or the whole mask).
    pub drawn: bool,
}

impl MaskStage {
    /// `drawn`: whether the mask has a drawn part (see [`Drawn::of`]).
    pub fn new(mask: &params::Mask, drawn: bool) -> Self {
        let complete = mask.feathers_whole();
        // A mask feathered whole is all in its plane: its ranges are measured elsewhere.
        let ranges = if complete { params::Mask { parts: Vec::new(), ..mask.clone() } } else { mask.clone() };
        Self { complete, drawn: drawn || complete, ..Self::parametric(&ranges) }
    }

    /// The parametric part alone (times the drawn part given to [`eval`](Self::eval)),
    /// then the mask's invert and opacity ([`Selection`] leaves them out: what a mask
    /// feathered whole is made from). For a mask
    /// that splits (`params::Mask::splits`): luminance and channel ranges multiply (each
    /// inverted and faded as its part asks, in its table), saturation and hue are its
    /// only, plain ones.
    pub fn parametric(mask: &params::Mask) -> Self {
        // Ranges in EV from middle grey, indexed by the linear value.
        let ev_lut = |f: fn(&PartKind) -> Option<[f32; 4]>| {
            let parts: Vec<(Range, bool, f32)> =
                mask.parts.iter().filter_map(|p| Some((Range::new(f(&p.kind)?), p.invert, p.opacity()))).collect();
            (!parts.is_empty()).then(|| {
                BitsLut::new(FLOOR, CEILING, FINE, move |y| {
                    let ev = (y / MIDDLE_GREY).log2();
                    parts.iter().fold(1.0, |m, (r, invert, opacity)| {
                        let v = r.eval(ev);
                        m * (if *invert { 1.0 - v } else { v }) * opacity
                    })
                })
            })
        };
        let luminance = ev_lut(|k| match k {
            PartKind::Luminance { range } => Some(*range),
            _ => None,
        });
        let channels = [
            ev_lut(|k| match k {
                PartKind::Red { range } => Some(*range),
                _ => None,
            }),
            ev_lut(|k| match k {
                PartKind::Green { range } => Some(*range),
                _ => None,
            }),
            ev_lut(|k| match k {
                PartKind::Blue { range } => Some(*range),
                _ => None,
            }),
        ];
        let saturation = mask.parts.iter().find_map(|p| match p.kind {
            PartKind::Saturation { range } => Some(range),
            _ => None,
        });
        let hue = mask.parts.iter().find_map(|p| match p.kind {
            PartKind::Hue { range } => Some(range),
            _ => None,
        });
        let xyz = color::xyz_from_rec2020();
        let d = [0, 1, 2].map(|c| xyz[0][c] + 15.0 * xyz[1][c] + 3.0 * xyz[2][c]);
        let white = color::white_xyz();
        let dw = white[0] + 15.0 * white[1] + 3.0 * white[2];
        let (un, vn) = (4.0 * white[0] / dw, 9.0 * white[1] / dw);
        let uv = [
            [0, 1, 2].map(|c| 13.0 * (4.0 * xyz[0][c] - un * d[c])),
            [0, 1, 2].map(|c| 13.0 * (9.0 * xyz[1][c] - vn * d[c])),
            d,
        ];
        Self {
            luminance,
            channels,
            saturation: saturation.map(Range::new),
            hue: hue.map(|r| {
                let r = Range::hue(r);
                let mut lut = Box::new([0.0f32; HUE_LUT + 1]);
                for (k, v) in lut.iter_mut().enumerate() {
                    *v = r.eval_hue(diamond_to_degrees(k as f32 * 4.0 / HUE_LUT as f32));
                }
                lut
            }),
            uv,
            invert: mask.invert,
            opacity: mask.opacity.clamp(0.0, 1.0),
            complete: false,
            drawn: false,
        }
    }

    /// `parametric` with invert and opacity, as the developer gives them.
    pub fn finish(&self, m: f32) -> f32 {
        (if self.invert { 1.0 - m } else { m }) * self.opacity
    }

    /// The mask at a pixel whose input is `c`, with the drawn part's alpha `drawn` there
    /// (1 without a drawn part; the whole mask if it is feathered whole).
    #[inline]
    pub fn eval(&self, c: Rgb, drawn: f32) -> f32 {
        if self.complete {
            return self.finish(drawn);
        }
        let mut m = drawn;
        if let Some(lut) = &self.luminance {
            m *= lut.eval(luminance(c));
        }
        for (lut, v) in self.channels.iter().zip(c) {
            if let Some(lut) = lut {
                m *= lut.eval(v);
            }
        }
        if m > 0.0 && (self.saturation.is_some() || self.hue.is_some()) {
            let dot = |row: &[f32; 3]| row[0] * c[0] + row[1] * c[1] + row[2] * c[2];
            let d = dot(&self.uv[2]);
            let (du, dv) = if d > 1e-12 { (dot(&self.uv[0]) / d, dot(&self.uv[1]) / d) } else { (0.0, 0.0) };
            let s = (du * du + dv * dv).sqrt();
            if let Some(r) = &self.saturation {
                m *= r.eval(s);
            }
            if let Some(lut) = &self.hue {
                let at = if s > 0.0 { diamond_angle(dv, du) * (HUE_LUT as f32 / 4.0) } else { 0.0 };
                m *= lut[(at + 0.5) as usize] * (s / NEUTRAL_SATURATION).min(1.0);
            }
        }
        if self.invert {
            m = 1.0 - m;
        }
        m * self.opacity
    }

    /// [`eval`](Self::eval) for many pixels: `drawn` holds their drawn part (empty
    /// without one), `out` gets the mask.
    #[inline]
    pub fn eval_all(&self, pixels: &[Rgb], drawn: &[f32], out: &mut [f32]) {
        if drawn.is_empty() {
            out.iter_mut().zip(pixels).for_each(|(o, c)| *o = self.eval(*c, 1.0));
        } else {
            out.iter_mut().zip(pixels).zip(drawn).for_each(|((o, c), d)| *o = self.eval(*c, *d));
        }
    }

    /// For the GPU (`point::gpu`): the mask's parts as JSON, and its tables one after the
    /// other (luminance, red, green, blue, hue: the ones it has, at the offsets the JSON
    /// gives, -1 for the others). The range tables share one indexing (`bits`).
    pub(crate) fn gpu_json(&self) -> (serde_json::Value, Vec<f32>) {
        let mut tables = Vec::new();
        let mut bits = serde_json::Value::Null;
        let mut add = |lut: &Option<BitsLut<f32>>| -> i64 {
            let Some(lut) = lut else { return -1 };
            let (shift, min, min_key, table) = lut.gpu_parts();
            let parts = serde_json::json!({ "shift": shift, "min": min, "minKey": min_key, "len": table.len() });
            assert!(bits.is_null() || bits == parts, "a mask's range tables are indexed alike");
            bits = parts;
            let at = tables.len() as i64;
            tables.extend_from_slice(table);
            at
        };
        let luminance = add(&self.luminance);
        let channels = self.channels.each_ref().map(&mut add);
        let hue = self.hue.as_ref().map_or(-1, |lut| {
            let at = tables.len() as i64;
            tables.extend_from_slice(&lut[..]);
            at
        });
        let json = serde_json::json!({
            "complete": self.complete,
            "invert": self.invert,
            "opacity": self.opacity,
            "luminance": luminance,
            "channels": channels,
            "hue": hue,
            "bits": bits,
            "saturation": self.saturation.map(|r| r.0),
            "uv": self.uv,
            "luma": color::LUMA_REC2020,
            "neutral": NEUTRAL_SATURATION,
            "hueScale": HUE_LUT as f32 / 4.0,
            "hueLast": HUE_LUT,
        });
        (json, tables)
    }

    /// The saturation (`s_uv`) and hue (degrees) a pixel is measured at.
    pub fn saturation_hue(&self, c: Rgb) -> (f32, f32) {
        let dot = |row: &[f32; 3]| row[0] * c[0] + row[1] * c[1] + row[2] * c[2];
        let d = dot(&self.uv[2]).max(1e-12);
        let (du, dv) = (dot(&self.uv[0]) / d, dot(&self.uv[1]) / d);
        ((du * du + dv * dv).sqrt(), atan2_degrees(dv, du))
    }
}

/// What a mask selects on its module's input, before feathering, invert and opacity:
/// how a mask feathered whole is measured. A mask that splits (`params::Mask::splits`)
/// is its drawn plane times its ranges ([`MaskStage::parametric`]); any other combines
/// its drawn planes ([`Drawn::segments`]) and ranges in order.
pub enum Selection {
    Split(Box<MaskStage>),
    Steps(Vec<(Step, MaskOp)>),
}

pub enum Step {
    /// Drawn plane `k` of the mask.
    Plane(usize),
    /// A range part, inverted if asked, times its opacity.
    Range { stage: Box<MaskStage>, invert: bool, opacity: f32 },
}

impl Selection {
    pub fn new(mask: &params::Mask) -> Self {
        if mask.splits() {
            let plain = params::Mask { invert: false, opacity: 1.0, ..mask.clone() };
            return Selection::Split(Box::new(MaskStage::parametric(&plain)));
        }
        let first = mask.parts.iter().position(|p| p.kind.is_range()).unwrap_or(mask.parts.len());
        let mut steps = Vec::new();
        let mut planes = 0;
        if first > 0 {
            steps.push((Step::Plane(0), MaskOp::Union));
            planes = 1;
        }
        for (i, p) in mask.parts.iter().enumerate().skip(first) {
            let op = if i == 0 { MaskOp::Union } else { p.op };
            let step = if p.kind.is_range() {
                let plain = MaskPart { invert: false, opacity: 1.0, ..p.clone() };
                let stage = Box::new(MaskStage::parametric(&params::Mask::of(vec![plain])));
                Step::Range { stage, invert: p.invert, opacity: p.opacity() }
            } else {
                planes += 1;
                Step::Plane(planes - 1)
            };
            steps.push((step, op));
        }
        Selection::Steps(steps)
    }

    /// How many drawn planes it reads (at most).
    fn planes(&self) -> usize {
        match self {
            Selection::Split(_) => 1,
            Selection::Steps(steps) => steps.iter().filter(|(s, _)| matches!(s, Step::Plane(_))).count(),
        }
    }

    /// The selection at each pixel of `input`, `plane(k)` giving the mask's drawn plane
    /// `k` over the same pixels (a mask that splits without one: 1 everywhere).
    pub fn eval_all<'a>(&self, input: &[Rgb], plane: impl Fn(usize) -> Option<&'a [f32]>) -> Vec<f32> {
        let planes: Vec<Option<&[f32]>> = (0..self.planes()).map(plane).collect();
        match self {
            Selection::Split(stage) => match planes[0] {
                Some(q) => input.iter().zip(q).map(|(px, d)| stage.eval(*px, *d)).collect(),
                None => input.iter().map(|px| stage.eval(*px, 1.0)).collect(),
            },
            Selection::Steps(steps) => input
                .iter()
                .enumerate()
                .map(|(k, px)| {
                    steps.iter().fold(0.0, |a, (step, op)| {
                        let b = match step {
                            Step::Plane(n) => planes[*n].map_or(0.0, |q| q[k]),
                            Step::Range { stage, invert, opacity } => {
                                let v = stage.eval(*px, 1.0);
                                (if *invert { 1.0 - v } else { v }) * opacity
                            }
                        };
                        op.apply(a, b)
                    })
                })
                .collect(),
        }
    }

    /// [`eval_all`](Self::eval_all) with the drawn planes of instance `id` among `planes`.
    pub fn eval_with(&self, input: &[Rgb], id: &str, planes: &[MaskPlane]) -> Vec<f32> {
        self.eval_all(input, |k| {
            let id = segment_id(id, k);
            planes.iter().find(|q| q.id == id).map(|q| q.alpha.as_slice())
        })
    }
}

/// The colours of the mask sliders' tracks (`apps/web/src/develop/masks.ts`), which
/// the mask overlay paints a part's values in. CSS gradients interpolate sRGB-encoded
/// values, and so does this.
pub struct ValueColors {
    stage: MaskStage,
    /// Hue in whole degrees → colour.
    hues: Vec<[f32; 3]>,
}

impl Default for ValueColors {
    fn default() -> Self {
        Self::new()
    }
}

impl ValueColors {
    pub fn new() -> Self {
        let stage = MaskStage::parametric(&params::Mask::default());
        Self { stage, hues: (0..360).map(|d| hue_rgb(d as f32)).collect() }
    }

    /// Black at -8 EV, white at +3 EV (as filmic shows them, roughly).
    pub fn luminance(&self, c: Rgb) -> [u8; 3] {
        [ev_level(luminance(c)); 3]
    }

    /// Channel `i` of `c` on the luminance scale, from black to that channel's colour.
    pub fn channel(&self, c: Rgb, i: usize) -> [u8; 3] {
        let mut out = [0; 3];
        out[i] = ev_level(c[i]);
        out
    }

    /// For the GPU's overlay (`point::gpu::GpuOverlay`): the constants, and the hues'
    /// colours (360 RGB rows).
    pub(crate) fn gpu_json(&self) -> (serde_json::Value, &[[f32; 3]]) {
        let json = serde_json::json!({
            "uv": self.stage.uv,
            "luma": color::LUMA_REC2020,
            "middleGrey": MIDDLE_GREY,
            "neutral": NEUTRAL_SATURATION,
            // `f32::to_degrees`' factor.
            "degrees": 1f32.to_degrees(),
            "stops": SATURATION_STOPS.map(|(at, _)| at),
            "stopColors": SATURATION_STOPS.map(|(_, c)| c),
        });
        (json, &self.hues)
    }

    /// Grey at 0, rust at 0.9, red-orange from 2.
    pub fn saturation(&self, c: Rgb) -> [u8; 3] {
        const STOPS: [(f32, [f32; 3]); 3] = SATURATION_STOPS;
        let (s, _) = self.stage.saturation_hue(c);
        let s = s.clamp(0.0, 2.0);
        let i = if s < STOPS[1].0 { 0 } else { 1 };
        let ((a, ca), (b, cb)) = (STOPS[i], STOPS[i + 1]);
        let t = (s - a) / (b - a);
        [0, 1, 2].map(|k| (ca[k] + (cb[k] - ca[k]) * t + 0.5) as u8)
    }

    /// The hue's colour, fading to grey where there is none (greys).
    pub fn hue(&self, c: Rgb) -> [u8; 3] {
        let (s, h) = self.stage.saturation_hue(c);
        let rgb = self.hues[(h as usize).min(359)];
        let t = (s / NEUTRAL_SATURATION).min(1.0);
        rgb.map(|v| ((128.0 + (v - 128.0) * t) + 0.5) as u8)
    }
}

/// The saturation view's colours, by saturation.
const SATURATION_STOPS: [(f32, [f32; 3]); 3] =
    [(0.0, [138.0, 138.0, 138.0]), (0.9, [196.0, 106.0, 60.0]), (2.0, [255.0, 58.0, 0.0])];

/// A linear value's level from black (-8 EV from middle grey) to white (+3 EV).
fn ev_level(v: f32) -> u8 {
    let ev = (v.max(1e-9) / MIDDLE_GREY).log2();
    (((ev + 8.0) / 11.0).clamp(0.0, 1.0) * 255.0 + 0.5) as u8
}

/// The colour of hue `degrees` (8-bit sRGB, as floats), as `hueCss` in TS gives it: a
/// colour 0.06 from white in u′v′ in that direction, scaled to its brightest channel.
fn hue_rgb(degrees: f32) -> [f32; 3] {
    let white = color::white_xyz();
    let d = white[0] + 15.0 * white[1] + 3.0 * white[2];
    let (un, vn) = (4.0 * white[0] / d, 9.0 * white[1] / d);
    let t = degrees.to_radians();
    let (u, v) = (un + 0.06 * t.cos(), vn + 0.06 * t.sin());
    let xyz = [9.0 * u / (4.0 * v), 1.0, (12.0 - 3.0 * u - 20.0 * v) / (4.0 * v)];
    let rgb = color::mul_vec(&color::REC709_FROM_XYZ, xyz).map(|c| c.max(0.0));
    let max = rgb[0].max(rgb[1]).max(rgb[2]).max(1e-9);
    rgb.map(|c| (color::srgb_oetf(c / max) * 255.0).round())
}

/// `atan2(y, x)` in degrees, 0 … 360, within about 0.01°, without a library call.
#[inline]
fn atan2_degrees(y: f32, x: f32) -> f32 {
    let (ax, ay) = (x.abs(), y.abs());
    let (lo, hi) = (ax.min(ay), ax.max(ay));
    if hi == 0.0 {
        return 0.0;
    }
    let t = lo / hi;
    let t2 = t * t;
    // Minimax polynomial for atan on [0, 1] (|error| < 1e-5 rad).
    let mut a = t * (0.999_866 + t2 * (-0.330_299_5 + t2 * (0.180_141 + t2 * (-0.085_133 + t2 * 0.020_835_1))));
    if ay > ax {
        a = std::f32::consts::FRAC_PI_2 - a;
    }
    if x < 0.0 {
        a = std::f32::consts::PI - a;
    }
    if y < 0.0 {
        a = -a;
    }
    let deg = a.to_degrees();
    if deg < 0.0 { deg + 360.0 } else { deg }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::{REC2020_FROM_REC709, mul_vec};
    use crate::params::{Mask, MaskPart, PartKind};

    fn range(kind: fn([f32; 4]) -> PartKind, r: [f32; 4]) -> MaskPart {
        MaskPart::range(kind(r))
    }
    fn lum(r: [f32; 4]) -> MaskPart {
        range(|range| PartKind::Luminance { range }, r)
    }
    fn hue(r: [f32; 4]) -> MaskPart {
        range(|range| PartKind::Hue { range }, r)
    }

    fn srgb(r: f32, g: f32, b: f32) -> Rgb {
        mul_vec(&REC2020_FROM_REC709, [r, g, b])
    }

    #[test]
    fn atan2_is_accurate() {
        for i in 0..720 {
            let a = (i as f32 * 0.5).to_radians();
            let (y, x) = a.sin_cos();
            let want = (y.atan2(x).to_degrees() + 360.0) % 360.0;
            let got = atan2_degrees(y * 3.0, x * 3.0);
            let diff = (got - want).abs().min(360.0 - (got - want).abs());
            assert!(diff < 0.01, "{i}: {got} vs {want}");
        }
    }

    #[test]
    fn channel_ranges_select_by_channel() {
        let red = |r| range(|range| PartKind::Red { range }, r);
        let reds = MaskStage::new(&Mask::of(vec![red([-1.0, 0.0, 3.0, 4.0])]), false);
        assert!(reds.eval([MIDDLE_GREY, 0.0, 0.0], 1.0) > 0.99);
        assert_eq!(reds.eval([MIDDLE_GREY / 8.0, 1.0, 1.0], 1.0), 0.0);
        // Ranges multiply.
        let blue = range(|range| PartKind::Blue { range }, [-20.0, -20.0, -4.0, -3.0]);
        let both = MaskStage::new(&Mask::of(vec![red([-1.0, 0.0, 3.0, 4.0]), blue]), false);
        assert!(both.eval([MIDDLE_GREY, 0.1, 0.001], 1.0) > 0.99);
        assert_eq!(both.eval([MIDDLE_GREY, 0.1, MIDDLE_GREY], 1.0), 0.0);
        assert_eq!(ValueColors::new().channel([0.0, MIDDLE_GREY * 16.0, 0.0], 1), [0, 255, 0]);
    }

    #[test]
    fn value_colours_follow_the_tracks() {
        let colors = ValueColors::new();
        assert_eq!(colors.luminance([MIDDLE_GREY / 512.0; 3]), [0; 3]);
        assert_eq!(colors.luminance([MIDDLE_GREY * 16.0; 3]), [255; 3]);
        assert_eq!(colors.saturation([0.2; 3]), [138; 3]);
        assert_eq!(colors.hue([0.2; 3]), [128; 3], "greys have no hue");
        let [r, g, b] = colors.hue(srgb(0.6, 0.05, 0.03));
        assert!(r > g && r > b, "{r} {g} {b}");
        let [r, g, b] = colors.hue(srgb(0.03, 0.05, 0.6));
        assert!(b > r && b > g, "{r} {g} {b}");
    }

    #[test]
    fn diamond_angles_round_trip() {
        for i in 0..360 {
            let a = (i as f32 + 0.25).to_radians();
            let (y, x) = a.sin_cos();
            let back = diamond_to_degrees(diamond_angle(y, x));
            assert!((back - (i as f32 + 0.25)).abs() < 0.01, "{i}: {back}");
        }
    }

    #[test]
    fn ranges_are_feathered_trapezoids() {
        let r = Range::new([0.0, 1.0, 2.0, 4.0]);
        assert_eq!(r.eval(-0.1), 0.0);
        assert_eq!(r.eval(0.5), 0.5);
        assert_eq!(r.eval(1.5), 1.0);
        assert_eq!(r.eval(3.0), 0.5);
        assert_eq!(r.eval(4.1), 0.0);
        // Hard edges, and unsorted values.
        assert_eq!(Range::new([1.0, 1.0, 2.0, 2.0]).eval(1.0), 1.0);
        assert_eq!(Range::new([2.0, 1.0, 0.0, 3.0]).eval(2.5), 0.5);
        // Hue ranges wrap around.
        let h = Range::hue([340.0, 350.0, 10.0, 20.0]);
        assert_eq!(h.eval_hue(0.0), 1.0);
        assert_eq!(h.eval_hue(345.0), 0.5);
        assert_eq!(h.eval_hue(15.0), 0.5);
        assert_eq!(h.eval_hue(180.0), 0.0);
    }

    #[test]
    fn hues_and_saturations_of_known_colours() {
        let stage = MaskStage::new(&Mask::default(), false);
        let (grey_s, _) = stage.saturation_hue([0.18; 3]);
        assert!(grey_s < 1e-3, "{grey_s}");
        for (rgb, hue) in
            [((1.0, 0.0, 0.0), 12.0), ((1.0, 1.0, 0.0), 86.0), ((0.0, 1.0, 0.0), 128.0), ((0.0, 0.0, 1.0), 266.0)]
        {
            let (s, h) = stage.saturation_hue(srgb(rgb.0, rgb.1, rgb.2));
            assert!((h - hue).abs() < 3.0 && s > 1.0, "{rgb:?}: {h}° s {s}");
        }
        // Exposure-invariant.
        let skin = srgb(0.6, 0.32, 0.21);
        let (s1, h1) = stage.saturation_hue(skin);
        let (s2, h2) = stage.saturation_hue(skin.map(|v| v * 8.0));
        assert!((s1 - s2).abs() < 1e-4 && (h1 - h2).abs() < 1e-3);
        assert!(s1 > 0.4 && s1 < 0.8, "{s1}");
    }

    #[test]
    fn parametric_masks_select_by_luminance_and_hue() {
        let mask = Mask::of(vec![lum([-1.0, 0.0, 2.0, 3.0])]);
        let stage = MaskStage::new(&mask, false);
        assert!(stage.eval([MIDDLE_GREY; 3], 1.0) > 0.99);
        assert_eq!(stage.eval([MIDDLE_GREY / 8.0; 3], 1.0), 0.0);
        assert!((stage.eval([MIDDLE_GREY / 2.0_f32.sqrt(); 3], 1.0) - 0.5).abs() < 0.02);
        // The drawn part multiplies; invert and opacity apply last.
        assert!((stage.eval([MIDDLE_GREY; 3], 0.25) - 0.25).abs() < 0.01);
        let inverted = MaskStage::new(&Mask { invert: true, opacity: 0.5, ..mask }, false);
        assert!((inverted.eval([MIDDLE_GREY / 8.0; 3], 1.0) - 0.5).abs() < 1e-6);

        let reds = MaskStage::new(&Mask::of(vec![hue([350.0, 0.0, 25.0, 40.0])]), false);
        assert!(reds.eval(srgb(0.5, 0.05, 0.03), 1.0) > 0.99);
        assert_eq!(reds.eval(srgb(0.05, 0.05, 0.5), 1.0), 0.0);
        // Greys have no hue.
        assert_eq!(reds.eval([0.2, 0.2, 0.2], 1.0), 0.0);
    }

    fn circle(x: f32, y: f32, r: f32) -> Shape {
        Shape::Ellipse { center: [x, y], radii: [r, r], rotation: 0.0, feather: 0.0, opacity: 1.0 }
    }

    #[test]
    fn shapes_combine_with_their_ops() {
        let frame = (200, 100);
        let whole = Region::full(200, 100);
        let at = |d: &Drawn, x: usize, y: usize| {
            let (r, alpha) = rasterize(d, frame, whole, &PhotoMaps::default()).unwrap();
            if x < r.x || y < r.y || x >= r.right() || y >= r.bottom() {
                0.0
            } else {
                alpha[(y - r.y) * r.width + x - r.x]
            }
        };
        // 25 px radii, centred at x = 80 and 100.
        let drawn = |op: MaskOp| Drawn {
            parts: vec![shape(circle(0.4, 0.5, 0.25), MaskOp::Difference), shape(circle(0.5, 0.5, 0.25), op)],
            feather: 0.0,
            edge_aware: false,
        };
        // Left circle only, overlap, right circle only.
        let sample = |op| [60, 90, 120].map(|x| at(&drawn(op), x, 50));
        assert_eq!(sample(MaskOp::Union), [1.0, 1.0, 1.0]);
        assert_eq!(sample(MaskOp::Intersection), [0.0, 1.0, 0.0]);
        assert_eq!(sample(MaskOp::Difference), [1.0, 0.0, 0.0]);
        assert_eq!(sample(MaskOp::Exclusion), [1.0, 0.0, 1.0]);
        // A clipped raster has the same pixels.
        let d = drawn(MaskOp::Exclusion);
        let (r, alpha) =
            rasterize(&d, frame, Region { x: 90, y: 40, width: 50, height: 20 }, &PhotoMaps::default()).unwrap();
        // …and stops where the shapes do (the right one ends at x = 125).
        assert_eq!(r, Region { x: 90, y: 40, width: 36, height: 20 });
        assert_eq!(alpha[10 * 36 + 30], at(&d, 120, 50));
        assert_eq!(alpha[10 * 36 + 30], 1.0);
        // Inverted, the right circle adds everything outside it: the whole frame.
        let mut inverted = drawn(MaskOp::Union);
        inverted.parts[1].invert = true;
        assert_eq!(rasterize(&inverted, frame, whole, &PhotoMaps::default()).unwrap().0, whole);
        assert_eq!([10, 60, 120, 190].map(|x| at(&inverted, x, 50)), [1.0, 1.0, 0.0, 1.0]);
        // At half opacity, intersected: half of the left circle where it meets the right.
        let mut faded = drawn(MaskOp::Intersection);
        faded.parts[1].opacity = 0.5;
        assert_eq!(sample_of(&faded, &at), [0.0, 0.5, 0.0]);
    }

    fn sample_of(d: &Drawn, at: &dyn Fn(&Drawn, usize, usize) -> f32) -> [f32; 3] {
        [60, 90, 120].map(|x| at(d, x, 50))
    }

    fn shape(s: Shape, op: MaskOp) -> Placed {
        Placed { kind: PlacedKind::Shape(s), op, invert: false, opacity: 1.0 }
    }

    #[test]
    fn map_ranges_multiply_the_shapes() {
        use crate::decode::Orient;
        // Near at the left, far at the right, over a 200 × 100 frame.
        let (w, h) = (20, 10);
        let nearness: Vec<f32> = (0..h).flat_map(|_| (0..w).map(|x| (w - x) as f32)).collect();
        let map = PhotoMap::from_net(MapKind::Depth, &nearness, w, h, Orient::default()).unwrap();
        let mut maps = PhotoMaps::default();
        maps.set(MapKind::Depth, Some(map.clone()));
        let frame = (200, 100);
        let whole = Region::full(200, 100);
        let far = MapRange { kind: MapKind::Depth, range: [0.5, 0.6, 1.0, 1.0], map: map.fingerprint };
        let depth = |op| Placed { kind: PlacedKind::Map(far), op, invert: false, opacity: 1.0 };
        // Alone, over the whole frame: 0 near, 1 far; without the map, 1 everywhere.
        let alone = Drawn { parts: vec![depth(MaskOp::Union)], feather: 0.0, edge_aware: false };
        let (r, alpha) = rasterize(&alone, frame, whole, &maps).unwrap();
        assert_eq!(r, whole);
        assert_eq!((alpha[50 * 200 + 10], alpha[50 * 200 + 190]), (0.0, 1.0));
        let (_, unmapped) = rasterize(&alone, frame, whole, &PhotoMaps::default()).unwrap();
        assert!(unmapped.iter().all(|a| *a == 1.0));
        // A sky range reads the sky map, not the depth one: without it, 1 everywhere.
        let sky = Placed { kind: PlacedKind::Map(MapRange { kind: MapKind::Sky, ..far }), ..depth(MaskOp::Union) };
        let (_, unskied) = rasterize(&Drawn { parts: vec![sky], ..alone.clone() }, frame, whole, &maps).unwrap();
        assert!(unskied.iter().all(|a| *a == 1.0));
        // Intersecting a circle across the middle: only its far half.
        let both = Drawn {
            parts: vec![shape(circle(0.5, 0.5, 0.4), MaskOp::Union), depth(MaskOp::Intersection)],
            ..alone.clone()
        };
        let (r, alpha) = rasterize(&both, frame, whole, &maps).unwrap();
        let at = |x: usize| alpha[(50 - r.y) * r.width + x - r.x];
        assert_eq!((at(70), at(130)), (0.0, 1.0));
        // In a union, everything far, and the whole circle.
        let union = Drawn { parts: vec![both.parts[0].clone(), depth(MaskOp::Union)], ..alone.clone() };
        let (r, alpha) = rasterize(&union, frame, whole, &maps).unwrap();
        assert_eq!(r, whole);
        assert_eq!([10, 70, 190].map(|x| alpha[50 * 200 + x]), [0.0, 1.0, 1.0]);
        // Keyed by the map of each part's kind.
        let mut p = EditParams::default();
        p.modules[0].mask = Some(Mask::of(vec![
            MaskPart::range(PartKind::Depth { range: far.range }),
            MaskPart::range(PartKind::Sky { range: far.range }),
        ]));
        let drawn = drawn_masks(&p, MapFingerprints([7, 9]));
        let keyed: Vec<u64> = drawn[0]
            .1
            .parts
            .iter()
            .map(|p| match p.kind {
                PlacedKind::Map(m) => m.map,
                _ => 0,
            })
            .collect();
        assert_eq!(keyed, vec![7, 9]);
    }

    #[test]
    fn guided_feathering_follows_edges() {
        // Dark left half, bright right half, and a hard mask edge on the image's edge.
        let (w, h) = (64, 16);
        let mut guide = Image::new(w, h);
        for (k, px) in guide.pixels.iter_mut().enumerate() {
            *px = if k % w < 32 { [0.02; 3] } else { [0.5; 3] };
        }
        let plane: Vec<f32> = (0..w * h).map(|k| if k % w >= 32 { 1.0 } else { 0.0 }).collect();
        let feathered = |edge_aware| {
            let mut p = plane.clone();
            feather(&mut p, &guide, 16.0, edge_aware, 1.0);
            p
        };
        let (guided, blurred) = (feathered(true), feathered(false));
        let row = 8 * w;
        // Both are in range. The blur spreads the edge over the feather; the guided filter
        // keeps it where the image's edge is.
        assert!(guided.iter().chain(&blurred).all(|v| (0.0..=1.0).contains(v)));
        assert!(blurred[row + 28] > 0.2 && blurred[row + 35] < 0.8, "{:?}", &blurred[row + 24..row + 40]);
        assert!(guided[row + 28] < 0.05 && guided[row + 35] > 0.95, "{:?}", &guided[row + 24..row + 40]);
    }

    #[test]
    fn drawn_skips_missing_shapes_and_identity_masks_are_inactive() {
        let mut p = EditParams::default();
        p.shapes.insert("a".into(), circle(0.5, 0.5, 0.1));
        let mask = Mask::of(vec![MaskPart::shape("a", MaskOp::Union), MaskPart::shape("gone", MaskOp::Union)]);
        assert_eq!(Drawn::of(&p, &mask).unwrap().parts.len(), 1);
        assert!(Drawn::of(&p, &Mask::default()).is_none());
        p.modules[0].mask = Some(Mask::default());
        assert!(active(&p.modules[0]).is_none());
        p.modules[0].mask = Some(Mask { opacity: 0.5, ..Mask::default() });
        assert!(active(&p.modules[0]).is_some());
        // Not on filmic.
        let last = p.modules.len() - 1;
        p.modules[last].mask = Some(Mask { opacity: 0.5, ..Mask::default() });
        assert!(active(&p.modules[last]).is_none());
    }

    #[test]
    fn masks_split_unless_ranges_combine_otherwise() {
        let circle = MaskPart::shape("a", MaskOp::Union);
        let l = lum([-1.0, 0.0, 2.0, 3.0]);
        let h = hue([350.0, 0.0, 25.0, 40.0]);
        let with = |op: MaskOp, p: &MaskPart| MaskPart { op, ..p.clone() };
        assert!(Mask::of(vec![circle.clone(), l.clone(), h.clone()]).splits());
        assert!(Mask::of(vec![l.clone(), with(MaskOp::Intersection, &circle)]).splits());
        // Two luminance ranges, one inverted: in one table.
        assert!(Mask::of(vec![l.clone(), MaskPart { invert: true, ..l.clone() }]).splits());
        assert!(!Mask::of(vec![l.clone(), with(MaskOp::Union, &h)]).splits());
        assert!(!Mask::of(vec![l.clone(), with(MaskOp::Union, &circle)]).splits());
        assert!(!Mask::of(vec![MaskPart { invert: true, ..h.clone() }]).splits());
        assert!(!Mask::of(vec![h.clone(), h.clone()]).splits());
        // Computed whole.
        assert!(Mask::of(vec![l.clone(), with(MaskOp::Union, &h)]).feathers_whole());
        assert!(!Mask::of(vec![circle.clone(), with(MaskOp::Difference, &circle)]).feathers_whole());
    }

    #[test]
    fn selections_combine_ranges_and_planes_in_order() {
        let grey = [MIDDLE_GREY; 3];
        let dark_red = srgb(0.05, 0.004, 0.003);
        let dark_blue = srgb(0.003, 0.004, 0.05);
        let pixels = [grey, dark_red, dark_blue];
        let l = lum([-1.0, -0.5, 2.0, 3.0]);
        let h = MaskPart { op: MaskOp::Union, ..hue([350.0, 0.0, 25.0, 40.0]) };
        // Mid-tones, or reds.
        let either = Selection::new(&Mask::of(vec![l.clone(), h.clone()]));
        let v = either.eval_all(&pixels, |_| None);
        assert!(v[0] > 0.99 && v[1] > 0.99 && v[2] == 0.0, "{v:?}");
        // Everything but mid-tones (an inverted range), then minus a plane.
        let plane = [0.0, 1.0, 0.0];
        let selection = Selection::new(&Mask::of(vec![
            MaskPart { invert: true, ..l.clone() },
            MaskPart { op: MaskOp::Union, ..hue([350.0, 0.0, 25.0, 40.0]) },
            MaskPart::shape("a", MaskOp::Difference),
        ]));
        let v = selection.eval_all(&pixels, |k| (k == 0).then_some(&plane[..]));
        assert!(v[0] == 0.0 && v[1] == 0.0 && v[2] > 0.99, "{v:?}");
        // A mask that splits: its plane times its ranges.
        let split = Selection::new(&Mask::of(vec![MaskPart::shape("a", MaskOp::Union), l]));
        let half = [0.5; 3];
        let v = split.eval_all(&pixels, |_| Some(&half[..]));
        assert!((v[0] - 0.5).abs() < 0.01 && v[1] == 0.0, "{v:?}");
    }

    #[test]
    fn segments_follow_the_ranges() {
        let mut p = EditParams::default();
        p.shapes.insert("a".into(), circle(0.5, 0.5, 0.1));
        p.shapes.insert("b".into(), circle(0.2, 0.5, 0.1));
        let l = lum([-1.0, 0.0, 2.0, 3.0]);
        let mask = Mask::of(vec![
            MaskPart::shape("a", MaskOp::Union),
            MaskPart::shape("b", MaskOp::Exclusion),
            MaskPart { op: MaskOp::Union, ..l },
            MaskPart { invert: true, ..MaskPart::shape("b", MaskOp::Difference) },
        ]);
        let segments = Drawn::segments(&p, &mask);
        assert_eq!(segments.iter().map(|d| d.parts.len()).collect::<Vec<_>>(), [2, 1]);
        // The later one stands alone, with its invert, combined in order by the selection.
        assert_eq!((segments[1].parts[0].op, segments[1].parts[0].invert), (MaskOp::Union, true));
        p.modules[0].mask = Some(mask);
        let ids: Vec<String> = drawn_masks(&p, MapFingerprints::default()).into_iter().map(|(id, _)| id).collect();
        assert_eq!(ids, ["exposure", "exposure#1"]);
        assert!(is_segment_of("exposure#1", "exposure") && !is_segment_of("exposure-2", "exposure"));
    }
}
