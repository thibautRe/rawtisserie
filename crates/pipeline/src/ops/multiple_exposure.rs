//! Multiple exposure: another photo blended into the base image (see
//! [`params::MultipleExposure`]).
//!
//! Both photos are developed the same way up to the base (demosaiced or binned, white
//! balanced for D65 light, in linear Rec.2020), so they blend as light does, before
//! anything else touches them. The other photo is scaled to cover this one's sensor,
//! centred, and read at whatever binning gives at least the resolution needed, after
//! the quarter turns and mirror it's given (as this photo is shown: they're carried to
//! the sensor through this photo's orientation). The modes are Fujifilm's in-camera ones;
//! lighten and darken may go from one photo to the other gradually (`transition`).
//!
//! Its mask (roadmap 4.17, [`LayerMask`]) is made there too, on the base, before any
//! other mask: drawn shapes are rasterised in the sensor frame at the base's binning (as
//! retouch spots are), ranges are measured on this photo (the module's input: where the
//! other one goes, not what it is), and the feather (blur or edge-aware, steered by this
//! photo) reads a margin around the pixels asked for, developed for it, so that a patch
//! gets the pixels of the whole base. The blend is then mixed in through the mask, in its
//! blend mode, like any instance's output. Raster shapes have no place there (they're
//! later instances' masks, in the output frame): `normalize` drops them.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::rc::Rc;

use crate::color;
use crate::decode::{Orient, RawPhoto};
use crate::demosaic;
use crate::image::{Image, Region};
use crate::ops::blend::Blend;
use crate::ops::mask::{self, Drawn, MaskStage, Selection};
use crate::params::{self, EditParams, ExposureBlend, ModuleKind};

/// The photos multiple exposures may blend in, by the SHA-256 of their file. Recipes
/// whose photo isn't here render without it.
#[derive(Clone, Default)]
pub struct ExposureStore {
    photos: HashMap<String, Rc<RawPhoto>>,
}

impl ExposureStore {
    pub fn insert(&mut self, sha256: &str, photo: RawPhoto) {
        self.photos.insert(sha256.to_ascii_lowercase(), Rc::new(photo));
    }

    pub fn contains(&self, sha256: &str) -> bool {
        self.photos.contains_key(&sha256.to_ascii_lowercase())
    }

    pub fn remove(&mut self, sha256: &str) -> bool {
        self.photos.remove(&sha256.to_ascii_lowercase()).is_some()
    }

    fn get(&self, sha256: &str) -> Option<Rc<RawPhoto>> {
        self.photos.get(&sha256.to_ascii_lowercase()).cloned()
    }
}

/// What a recipe blends into the base: the other photo and how.
#[derive(Clone)]
pub struct Layer {
    pub photo: Rc<RawPhoto>,
    pub blend: ExposureBlend,
    /// Gains on this photo and on the other.
    pub gains: [f32; 2],
    /// Lighten and darken's transition, in EV.
    pub transition: f32,
    /// How the other photo is turned on this one's sensor (flip first, then quarter turns).
    pub orient: Orient,
    /// Where it goes, if not everywhere.
    pub mask: Option<LayerMask>,
    /// Changes with any of them (never 0, which stands for no layer in cache keys).
    pub key: u64,
}

impl Layer {
    /// The layer of `params`' enabled multiple exposure on `base`, if it has a photo
    /// `store` has.
    pub fn of(params: &EditParams, base: &RawPhoto, store: &ExposureStore) -> Option<Layer> {
        let instance = params.modules.iter().find(|m| m.enabled && m.module.kind() == ModuleKind::MultipleExposure)?;
        let m = <params::MultipleExposure as params::ModuleParams>::get(&instance.module)?;
        let mask = LayerMask::of(params, instance);
        let photo_ref = m.photo.as_ref()?;
        let photo = store.get(&photo_ref.sha256)?;
        // As this photo is shown: its orientation and the geometry's turns.
        let shown = params
            .get::<params::Geometry>()
            .map_or(base.orientation, |g| base.orientation.then(g.rotation % 4, g.flip_horizontal));
        let orient = on_sensor(shown, m.rotation % 4, m.flip_horizontal);
        let half = m.balance.clamp(-10.0, 10.0) / 2.0;
        let gains = [(-half).exp2(), half.exp2()];
        let transition = m.transition.clamp(0.0, 10.0);
        let mut h = std::collections::hash_map::DefaultHasher::new();
        photo_ref.sha256.to_ascii_lowercase().hash(&mut h);
        // Its fast copy or the file (roadmap 10.4): the same photo, not the same samples.
        photo.fast_block().hash(&mut h);
        m.blend.hash(&mut h);
        gains.map(f32::to_bits).hash(&mut h);
        transition.to_bits().hash(&mut h);
        (orient.flip, orient.quarter_turns).hash(&mut h);
        if let Some(mask) = &mask {
            serde_json::to_string(&(&mask.mask, &mask.drawn)).unwrap_or_default().hash(&mut h);
        }
        Some(Layer { photo, blend: m.blend, gains, transition, orient, mask, key: h.finish().max(1) })
    }

    /// The cache key of an optional layer: 0 without one.
    pub fn key_of(layer: Option<&Layer>) -> u64 {
        layer.map_or(0, |l| l.key)
    }

    /// Blend this layer into `img`, pixels `at` of `base`'s base image for `factor`.
    pub fn apply(&self, img: &mut Image, base: &RawPhoto, factor: usize, at: Region) {
        let other = other_region(base, &self.photo, self.orient, factor, at);
        let Some(mask) = &self.mask else {
            blend(img, &other, self.blend, self.gains, self.transition);
            return;
        };
        let values = mask.values(base, factor, at, Some(img));
        let mut blended = img.clone();
        blend(&mut blended, &other, self.blend, self.gains, self.transition);
        Blend::scene(&mask.mask).mix_all(&mut img.pixels, &blended.pixels, &values);
    }
}

/// A multiple exposure's mask, made on the base (see the module's docs).
#[derive(Clone, Debug)]
pub struct LayerMask {
    /// Without depth ranges (nor other masks: `EditParams::normalize`).
    pub mask: params::Mask,
    /// Its drawn planes ([`Drawn::segments`]).
    pub drawn: Vec<Drawn>,
}

impl LayerMask {
    /// The mask of `instance` (a multiple exposure of `params`), if it has one that does anything.
    pub fn of(params: &EditParams, instance: &params::ModuleInstance) -> Option<Self> {
        let m = mask::active(instance)?;
        // No depth or sky: its mask is made on the base, of this photo alone.
        let mut m = m.clone();
        m.parts.retain(|p| {
            !matches!(
                p.kind,
                params::PartKind::Depth { .. } | params::PartKind::Sky { .. } | params::PartKind::Raster { .. }
            )
        });
        let drawn = Drawn::segments(params, &m);
        Some(Self { mask: m, drawn })
    }

    /// How far its feather reads around each pixel, in base pixels at `scale`.
    fn margin(&self, scale: f32) -> usize {
        if self.mask.feathers_whole() {
            mask::feather_margin(self.mask.feather, self.mask.edge_aware, scale)
        } else {
            self.drawn.iter().map(|d| d.margin(scale)).max().unwrap_or(0)
        }
    }

    /// The mask over pixels `at` of `photo`'s base image for `factor`, 0 … 1, measured on
    /// that base (`input`, when given, holds its pixels `at`). The same values whatever
    /// `at` is.
    pub fn values(&self, photo: &RawPhoto, factor: usize, at: Region, input: Option<&Image>) -> Vec<f32> {
        let factor = factor.max(1);
        let scale = 1.0 / factor as f32;
        let frame = demosaic::base_size(photo, factor);
        let padded = at.padded(self.margin(scale), frame.0, frame.1);
        let developed;
        let guide = match input {
            Some(img) if padded == at => img,
            _ => {
                developed = demosaic::develop_base_region(photo, factor, padded);
                &developed
            }
        };
        let n = padded.width * padded.height;
        let mut planes: Vec<Vec<f32>> = self
            .drawn
            .iter()
            .map(|d| {
                let mut p = vec![0.0f32; n];
                if let Some((r, alpha)) = mask::rasterize(d, frame, padded, &crate::maps::PhotoMaps::default()) {
                    for (row, src) in alpha.chunks_exact(r.width).enumerate() {
                        let k = (r.y - padded.y + row) * padded.width + (r.x - padded.x);
                        p[k..k + r.width].copy_from_slice(src);
                    }
                }
                p
            })
            .collect();
        let values = if self.mask.feathers_whole() {
            let mut v = Selection::new(&self.mask).eval_all(&guide.pixels, |k| planes.get(k).map(Vec::as_slice));
            mask::feather(&mut v, guide, self.mask.feather, self.mask.edge_aware, scale);
            let stage = MaskStage::parametric(&self.mask);
            v.into_iter().map(|a| stage.finish(a)).collect::<Vec<f32>>()
        } else {
            let plane = planes.first_mut();
            if let (Some(p), Some(d)) = (plane, self.drawn.first()) {
                mask::feather(p, guide, d.feather, d.edge_aware, scale);
            }
            let plane = planes.first();
            let stage = MaskStage::new(&self.mask, plane.is_some());
            guide.pixels.iter().enumerate().map(|(k, px)| stage.eval(*px, plane.map_or(1.0, |p| p[k]))).collect()
        };
        if padded == at {
            return values;
        }
        let (x, y) = (at.x - padded.x, at.y - padded.y);
        (0..at.height).flat_map(|j| &values[(y + j) * padded.width + x..][..at.width]).copied().collect()
    }
}

/// `turns` clockwise quarter turns then an optional mirror, given as a photo is `shown`,
/// carried to its sensor: shown⁻¹ ∘ them ∘ shown.
fn on_sensor(shown: Orient, turns: u8, flip: bool) -> Orient {
    shown.then(turns, flip).then((4 - shown.quarter_turns) % 4, shown.flip)
}

/// A point of an image `orient` made from one `size` (before it), back on that one.
/// Continuous coordinates: (0, 0) is the top left corner.
fn unorient(orient: Orient, size: (f32, f32), (mut x, mut y): (f32, f32)) -> (f32, f32) {
    // `orient` mirrors first (x → w − x), then turns clockwise ((x, y) → (h − y, x) on a
    // w × h image): undone in the reverse order, each turn from the size before it.
    let turns = orient.quarter_turns % 4;
    for i in (0..turns).rev() {
        let height_before = if i % 2 == 0 { size.1 } else { size.0 };
        (x, y) = (y, height_before - x);
    }
    if orient.flip {
        x = size.0 - x;
    }
    (x, y)
}

/// Pixels `at` of `other` as it lies on `base`'s base image for `factor`: turned by
/// `orient`, scaled to cover it, centred. The same pixels whatever `at` is (regions
/// match whole renders).
pub fn other_region(base: &RawPhoto, other: &RawPhoto, orient: Orient, factor: usize, at: Region) -> Image {
    let factor = factor.max(1);
    let turned = orient != Orient::default();
    let (other_w, other_h) =
        if orient.swaps_axes() { (other.height, other.width) } else { (other.width, other.height) };
    if !turned && (base.width, base.height) == (other_w, other_h) {
        return demosaic::develop_base_region(other, factor, at);
    }
    let scale = (base.width as f32 / other_w as f32).max(base.height as f32 / other_h as f32);
    let offset =
        ((base.width as f32 - scale * other_w as f32) / 2.0, (base.height as f32 - scale * other_h as f32) / 2.0);
    // Binned as much as possible while keeping at least the resolution needed.
    let other_factor = ((factor as f32 / scale).floor() as usize).clamp(1, 64);
    let (ow, oh) = demosaic::base_size(other, other_factor);
    // A point on the base image (in its pixels) → on the other's for `other_factor`.
    let map = |u: f32, v: f32| {
        let turned = (
            (u * factor as f32 - offset.0) / scale / other_factor as f32,
            (v * factor as f32 - offset.1) / scale / other_factor as f32,
        );
        unorient(orient, (ow as f32, oh as f32), turned)
    };
    // The part of the other's base the region reads, from its corners, with a pixel around.
    let corners = [(at.x, at.y), (at.right(), at.y), (at.x, at.bottom()), (at.right(), at.bottom())]
        .map(|(x, y)| map(x as f32, y as f32));
    let span = |lo: f32, hi: f32, size: usize| {
        let lo = ((lo.floor() - 1.0).max(0.0) as usize).min(size - 1);
        let hi = ((hi.ceil() + 1.0).max(0.0) as usize).clamp(lo + 1, size);
        (lo, hi)
    };
    let (x0, x1) = span(
        corners.iter().map(|c| c.0).fold(f32::INFINITY, f32::min),
        corners.iter().map(|c| c.0).fold(f32::NEG_INFINITY, f32::max),
        ow,
    );
    let (y0, y1) = span(
        corners.iter().map(|c| c.1).fold(f32::INFINITY, f32::min),
        corners.iter().map(|c| c.1).fold(f32::NEG_INFINITY, f32::max),
        oh,
    );
    let src_at = Region { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    let src = demosaic::develop_base_region(other, other_factor, src_at);
    let mut out = Image::new(at.width, at.height);
    for (j, y) in (at.y..at.bottom()).enumerate() {
        let row = &mut out.pixels[j * at.width..(j + 1) * at.width];
        for (px, x) in row.iter_mut().zip(at.x..at.right()) {
            let (u, v) = map(x as f32 + 0.5, y as f32 + 0.5);
            *px = src.sample_bilinear(u - x0 as f32, v - y0 as f32);
        }
    }
    out
}

/// Blend `other` into `img` (same size), with `gains` on each (`img`'s, then `other`'s).
/// Lighten and darken go from one to the other over `transition` EV of difference in
/// luminance (0: at once).
pub fn blend(img: &mut Image, other: &Image, mode: ExposureBlend, gains: [f32; 2], transition: f32) {
    debug_assert_eq!((img.width, img.height), (other.width, other.height));
    let [ga, gb] = gains;
    let pairs = img.pixels.iter_mut().zip(&other.pixels);
    match mode {
        ExposureBlend::Additive => pairs.for_each(|(a, b)| *a = std::array::from_fn(|c| ga * a[c] + gb * b[c])),
        ExposureBlend::Average => pairs.for_each(|(a, b)| *a = std::array::from_fn(|c| 0.5 * (ga * a[c] + gb * b[c]))),
        ExposureBlend::Lighten | ExposureBlend::Darken => {
            let lighten = mode == ExposureBlend::Lighten;
            let sign = if lighten { 1.0 } else { -1.0 };
            pairs.for_each(|(a, b)| {
                let (a2, b2) = (a.map(|v| ga * v), b.map(|v| gb * v));
                let (la, lb) = (color::luminance(a2), color::luminance(b2));
                if transition > 0.0 {
                    // How far the other is past this one, in EV, across the transition.
                    let d = sign * (lb.max(1e-9).log2() - la.max(1e-9).log2());
                    let t = (d / transition + 0.5).clamp(0.0, 1.0);
                    let w = t * t * (3.0 - 2.0 * t);
                    *a = std::array::from_fn(|c| a2[c] + w * (b2[c] - a2[c]));
                } else {
                    *a = if (lb > la) == lighten { b2 } else { a2 };
                }
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(pixels: Vec<[f32; 3]>) -> Image {
        Image { width: pixels.len(), height: 1, pixels }
    }

    #[test]
    fn modes() {
        let a = image(vec![[0.2, 0.2, 0.2], [0.8, 0.1, 0.1]]);
        let b = image(vec![[0.1, 0.1, 0.1], [0.2, 0.4, 0.2]]);
        let run = |mode, gains, transition| {
            let mut img = a.clone();
            blend(&mut img, &b, mode, gains, transition);
            img.pixels
        };
        assert_eq!(run(ExposureBlend::Additive, [1.0, 2.0], 0.0)[0], [0.4, 0.4, 0.4]);
        assert_eq!(run(ExposureBlend::Additive, [0.5, 2.0], 0.0)[0], [0.3, 0.3, 0.3]);
        assert_eq!(run(ExposureBlend::Average, [1.0, 1.0], 0.0)[0], [0.15000001, 0.15000001, 0.15000001]);
        // By luminance, not per channel: green weighs most.
        assert_eq!(run(ExposureBlend::Lighten, [1.0, 1.0], 0.0), vec![[0.2, 0.2, 0.2], [0.2, 0.4, 0.2]]);
        assert_eq!(run(ExposureBlend::Darken, [1.0, 1.0], 0.0), vec![[0.1, 0.1, 0.1], [0.8, 0.1, 0.1]]);
        // A transition mixes them where they're close: 1 EV apart, across 4 EV.
        let soft = run(ExposureBlend::Lighten, [1.0, 1.0], 4.0)[0];
        assert!(soft[0] > 0.1 && soft[0] < 0.2, "{soft:?}");
        assert!(
            (run(ExposureBlend::Lighten, [1.0, 1.0], 4.0)[0][0] + run(ExposureBlend::Darken, [1.0, 1.0], 4.0)[0][0]
                - 0.3)
                .abs()
                < 1e-6
        );
        // Past it, one alone.
        assert_eq!(run(ExposureBlend::Lighten, [1.0, 1.0], 1.0)[0], [0.2, 0.2, 0.2]);
    }

    #[test]
    fn orientations() {
        let shown = |exif| Orient::from_exif(exif);
        // Shown as on the sensor: as given.
        assert_eq!(on_sensor(shown(1), 1, false), Orient { flip: false, quarter_turns: 1 });
        // A turn commutes with the photo's; a mirror as shown is a vertical one on a sensor turned a quarter.
        assert_eq!(on_sensor(shown(6), 1, false), Orient { flip: false, quarter_turns: 1 });
        assert_eq!(on_sensor(shown(6), 0, true), Orient { flip: true, quarter_turns: 2 });
        // `unorient` undoes each: corners go back to corners.
        let size = (6.0, 4.0);
        let back = |o: Orient, p| unorient(o, size, p);
        // Turned clockwise, the top left corner is the original's bottom left.
        assert_eq!(back(Orient { flip: false, quarter_turns: 1 }, (0.0, 0.0)), (0.0, 4.0));
        assert_eq!(back(Orient { flip: false, quarter_turns: 2 }, (0.0, 0.0)), (6.0, 4.0));
        assert_eq!(back(Orient { flip: false, quarter_turns: 3 }, (0.0, 0.0)), (6.0, 0.0));
        assert_eq!(back(Orient { flip: true, quarter_turns: 0 }, (1.0, 1.0)), (5.0, 1.0));
        // Mirrored, then turned: the top left is the mirror's bottom left, the original's bottom right.
        assert_eq!(back(Orient { flip: true, quarter_turns: 1 }, (0.0, 0.0)), (6.0, 4.0));
    }
}
