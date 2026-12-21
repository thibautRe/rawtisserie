//! Depth maps (roadmap 4.23): how far each part of a photo is, from near (0) to far (1),
//! for masks that select a range of depth (`params::Mask::depth`). Estimated once per
//! photo by a neural net (Distill-Any-Depth Small, run outside the pipeline: onnxruntime
//! on the server), so like the focus map it's a property of the capture, not of a recipe.
//!
//! The net sees the photo upright, as a new import develops it but without lens
//! correction ([`model_image`]), [`MODEL_SHORT_SIDE`] pixels on its short side, and
//! answers relative inverse depth. [`DepthMap::from_nearness`] turns that around into
//! the sensor frame (the base image, before orientation) and from near to far, between
//! the 1st and 99th percentiles (the net's scale and offset mean nothing), so a map is
//! placed on a version's output by the same `SensorMapping` as shapes.
//!
//! Stored as [`DepthMap::to_bytes`]: `RTDEPTH1`, width and height (little-endian u32),
//! then the values ([`LEVELS`] of them: the net is a few percent off, finer means
//! nothing) as residuals from the left neighbour (the one above for the first column),
//! wrapping u16, their low and high bytes as two planes, deflated: a few hundred KB.

use std::io::{Read, Write};

use crate::decode::Orient;
use crate::image::Rgba8;

/// The net's input: the photo's short side, in pixels (a multiple of [`PATCH`]).
pub const MODEL_SHORT_SIDE: usize = 770;
/// The net's patches: its input's sides are multiples of this.
pub const PATCH: usize = 14;
/// ImageNet's mean and standard deviation, which the net's input is normalised by.
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];
/// The nearness percentiles that become near (0) and far (1).
const PERCENTILES: (f32, f32) = (0.01, 0.99);

const MAGIC: &[u8; 8] = b"RTDEPTH1";
/// The values from near (0) to far (`LEVELS - 1`).
pub const LEVELS: u16 = 1024;
const TOP: f32 = (LEVELS - 1) as f32;

/// The net's input made from a render of the photo (upright, `MODEL_SHORT_SIDE` on its
/// short side give or take a pixel): its size in patches, then RGB planes normalised by
/// ImageNet's statistics, `(1, 3, height, width)`.
#[derive(Clone, Debug)]
pub struct ModelInput {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<f32>,
}

/// The size of the net's input for an upright image of `width × height`: the short side
/// [`MODEL_SHORT_SIDE`], the long one in proportion, both multiples of [`PATCH`].
pub fn model_size(width: usize, height: usize) -> (usize, usize) {
    let short = width.min(height).max(1) as f32;
    let side = |v: usize| {
        let s = (v as f32 * MODEL_SHORT_SIDE as f32 / short / PATCH as f32).round() as usize;
        s.max(1) * PATCH
    };
    (side(width), side(height))
}

/// The net's input from `img` (sRGB, upright), resampled bilinearly to [`model_size`].
pub fn model_image(img: &Rgba8) -> ModelInput {
    let (width, height) = model_size(img.width, img.height);
    let plane = width * height;
    let mut pixels = vec![0.0f32; 3 * plane];
    let sx = img.width as f32 / width as f32;
    let sy = img.height as f32 / height as f32;
    let at = |x: usize, y: usize, c: usize| f32::from(img.data[(y * img.width + x) * 4 + c]) / 255.0;
    for y in 0..height {
        let fy = ((y as f32 + 0.5) * sy - 0.5).clamp(0.0, (img.height - 1) as f32);
        let (y0, ty) = (fy as usize, fy.fract());
        let y1 = (y0 + 1).min(img.height - 1);
        for x in 0..width {
            let fx = ((x as f32 + 0.5) * sx - 0.5).clamp(0.0, (img.width - 1) as f32);
            let (x0, tx) = (fx as usize, fx.fract());
            let x1 = (x0 + 1).min(img.width - 1);
            for c in 0..3 {
                let top = at(x0, y0, c) * (1.0 - tx) + at(x1, y0, c) * tx;
                let bottom = at(x0, y1, c) * (1.0 - tx) + at(x1, y1, c) * tx;
                let v = top * (1.0 - ty) + bottom * ty;
                pixels[c * plane + y * width + x] = (v - MEAN[c]) / STD[c];
            }
        }
    }
    ModelInput { width, height, pixels }
}

/// A photo's depth, near (0) to far (1), on a grid over the sensor frame.
#[derive(Clone, Debug, PartialEq)]
pub struct DepthMap {
    pub width: usize,
    pub height: usize,
    /// Row-major, 0 (near) … `LEVELS − 1` (far).
    pub values: Vec<u16>,
    /// What tells maps apart in cache keys: a hash of the values (never 0).
    pub fingerprint: u64,
}

impl DepthMap {
    fn new(width: usize, height: usize, values: Vec<u16>) -> Self {
        // FNV-1a: maps differ everywhere, any hash tells them apart.
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for v in [width as u16, height as u16].iter().chain(&values) {
            for b in v.to_le_bytes() {
                h = (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
            }
        }
        Self { width, height, values, fingerprint: h.max(1) }
    }

    /// The map from the net's answer for a photo: `nearness` over `width × height`
    /// (upright, larger nearer), turned into the sensor frame by undoing `orient`.
    pub fn from_nearness(nearness: &[f32], width: usize, height: usize, orient: Orient) -> Result<Self, String> {
        if width == 0 || height == 0 || nearness.len() != width * height {
            return Err(format!("{} values for {width} × {height}", nearness.len()));
        }
        let mut sorted: Vec<f32> = nearness.iter().copied().filter(|v| v.is_finite()).collect();
        if sorted.is_empty() {
            return Err("no finite values".into());
        }
        sorted.sort_unstable_by(f32::total_cmp);
        let at = |q: f32| sorted[((sorted.len() - 1) as f32 * q).round() as usize];
        let (near_lo, near_hi) = (at(PERCENTILES.0), at(PERCENTILES.1));
        let span = (near_hi - near_lo).max(f32::EPSILON);
        let far = |n: f32| {
            let n = if n.is_finite() { n } else { near_lo };
            let d = 1.0 - ((n - near_lo) / span).clamp(0.0, 1.0);
            (d * TOP).round() as u16
        };
        // The sensor frame's grid: the upright one, its axes swapped back if rotated.
        let (mw, mh) = if orient.swaps_axes() { (height, width) } else { (width, height) };
        let mut values = vec![0u16; mw * mh];
        for my in 0..mh {
            for mx in 0..mw {
                let (ux, uy) = upright(orient, mx, my, mw, mh);
                values[my * mw + mx] = far(nearness[uy * width + ux]);
            }
        }
        Ok(Self::new(mw, mh, values))
    }

    /// How deep the sensor position `(u, v)` is (normalised, 0 … 1 across the frame),
    /// interpolated bilinearly: 0 near … 1 far.
    pub fn at(&self, u: f32, v: f32) -> f32 {
        let fx = (u * self.width as f32 - 0.5).clamp(0.0, (self.width - 1) as f32);
        let fy = (v * self.height as f32 - 0.5).clamp(0.0, (self.height - 1) as f32);
        let (x0, y0) = (fx as usize, fy as usize);
        let (x1, y1) = ((x0 + 1).min(self.width - 1), (y0 + 1).min(self.height - 1));
        let (tx, ty) = (fx.fract(), fy.fract());
        let g = |x: usize, y: usize| f32::from(self.values[y * self.width + x]);
        let top = g(x0, y0) * (1.0 - tx) + g(x1, y0) * tx;
        let bottom = g(x0, y1) * (1.0 - tx) + g(x1, y1) * tx;
        (top * (1.0 - ty) + bottom * ty) / TOP
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = MAGIC.to_vec();
        out.extend_from_slice(&(self.width as u32).to_le_bytes());
        out.extend_from_slice(&(self.height as u32).to_le_bytes());
        let (w, n) = (self.width, self.values.len());
        let mut raw = vec![0u8; 2 * n];
        for (k, v) in self.values.iter().enumerate() {
            let prev = if k % w > 0 {
                self.values[k - 1]
            } else if k >= w {
                self.values[k - w]
            } else {
                0
            };
            let [lo, hi] = v.wrapping_sub(prev).to_le_bytes();
            (raw[k], raw[n + k]) = (lo, hi);
        }
        let mut deflate = flate2::write::DeflateEncoder::new(out, flate2::Compression::new(6));
        deflate.write_all(&raw).expect("writing to memory");
        deflate.finish().expect("writing to memory")
    }

    pub fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        let header = MAGIC.len() + 8;
        if bytes.len() < header || &bytes[..MAGIC.len()] != MAGIC {
            return Err("not a depth map".into());
        }
        let word = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().expect("4 bytes")) as usize;
        let (width, height) = (word(MAGIC.len()), word(MAGIC.len() + 4));
        if width == 0 || height == 0 || width > 1 << 14 || height > 1 << 14 {
            return Err(format!("a depth map of {width} × {height}"));
        }
        let mut raw = Vec::with_capacity(width * height * 2);
        flate2::read::DeflateDecoder::new(&bytes[header..])
            .take((width * height * 2 + 1) as u64)
            .read_to_end(&mut raw)
            .map_err(|e| e.to_string())?;
        if raw.len() != width * height * 2 {
            return Err(format!("{} bytes of values for {width} × {height}", raw.len()));
        }
        let n = width * height;
        let mut values = vec![0u16; n];
        for k in 0..n {
            let prev = if k % width > 0 {
                values[k - 1]
            } else if k >= width {
                values[k - width]
            } else {
                0
            };
            values[k] = prev.wrapping_add(u16::from_le_bytes([raw[k], raw[n + k]]));
        }
        if values.iter().any(|v| *v >= LEVELS) {
            return Err("depth values out of range".into());
        }
        Ok(Self::new(width, height, values))
    }
}

/// Where the sensor frame's cell `(x, y)` of a `w × h` grid lands once `orient` brings it
/// upright (mirrored first, then turned clockwise).
fn upright(orient: Orient, x: usize, y: usize, w: usize, h: usize) -> (usize, usize) {
    let x = if orient.flip { w - 1 - x } else { x };
    match orient.quarter_turns % 4 {
        0 => (x, y),
        1 => (h - 1 - y, x),
        2 => (w - 1 - x, h - 1 - y),
        _ => (y, w - 1 - x),
    }
}

/// The colours depth is shown in, near (0) to far (1), evenly spaced: the mask editor's
/// depth track draws the same (`masks.ts`).
pub const COLORS: [[u8; 3]; 3] = [[0xff, 0xf0, 0xc0], [0xd0, 0x70, 0x3a], [0x26, 0x30, 0x4f]];

/// The colour of depth `d` (0 near … 1 far), between [`COLORS`].
pub fn color(d: f32) -> [u8; 3] {
    let t = d.clamp(0.0, 1.0) * (COLORS.len() - 1) as f32;
    let i = (t as usize).min(COLORS.len() - 2);
    let f = t - i as f32;
    let (a, b) = (COLORS[i], COLORS[i + 1]);
    std::array::from_fn(|c| (f32::from(a[c]) * (1.0 - f) + f32::from(b[c]) * f).round() as u8)
}

/// A depth range's alpha at depth `d`: 0 below `a`, rising to 1 at `b`, 1 up to `c`,
/// falling to 0 at `d` (like the mask's other ranges).
pub fn range_alpha(r: [f32; 4], d: f32) -> f32 {
    let [a, b, c, e] = r;
    if d < a || d > e {
        0.0
    } else if d < b {
        if b > a { (d - a) / (b - a) } else { 1.0 }
    } else if d <= c {
        1.0
    } else if e > c {
        (e - d) / (e - c)
    } else {
        1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(w: usize, h: usize) -> Vec<f32> {
        // Nearer to the right and to the bottom: a value per cell, all different.
        (0..h).flat_map(|y| (0..w).map(move |x| (y * w + x) as f32)).collect()
    }

    #[test]
    fn model_size_keeps_the_short_side_and_patches() {
        assert_eq!(model_size(6000, 4000), (1162, 770));
        assert_eq!(model_size(4000, 6000), (770, 1162));
        assert_eq!(model_size(800, 800), (770, 770));
        let (w, h) = model_size(7000, 3000);
        assert_eq!((w % PATCH, h), (0, 770));
    }

    #[test]
    fn bytes_round_trip() {
        let m = DepthMap::from_nearness(&ramp(5, 3), 5, 3, Orient::default()).unwrap();
        let back = DepthMap::from_bytes(&m.to_bytes()).unwrap();
        assert_eq!(back, m);
        assert!(DepthMap::from_bytes(b"RTDEPTH0").is_err());
    }

    #[test]
    fn near_is_zero_and_far_one() {
        let m = DepthMap::from_nearness(&ramp(10, 10), 10, 10, Orient::default()).unwrap();
        // The nearest (largest nearness) is at the bottom right.
        assert_eq!(m.values[99], 0);
        assert_eq!(m.values[0], LEVELS - 1);
        assert!(m.at(0.99, 0.99) < 0.05 && m.at(0.01, 0.01) > 0.95);
    }

    #[test]
    fn orientation_is_undone() {
        // An upright 3 × 2 answer for a sensor turned a quarter clockwise: the sensor
        // frame is 2 × 3, and its top-left cell is the upright top-right one.
        let orient = Orient { flip: false, quarter_turns: 1 };
        let m = DepthMap::from_nearness(&ramp(3, 2), 3, 2, orient).unwrap();
        assert_eq!((m.width, m.height), (2, 3));
        let plain = DepthMap::from_nearness(&ramp(3, 2), 3, 2, Orient::default()).unwrap();
        assert_eq!(m.values[0], plain.values[2]);
        // Every orientation keeps the values, only placed differently.
        for flip in [false, true] {
            for quarter_turns in 0..4 {
                let m = DepthMap::from_nearness(&ramp(3, 2), 3, 2, Orient { flip, quarter_turns }).unwrap();
                let mut a = m.values.clone();
                let mut b = plain.values.clone();
                a.sort_unstable();
                b.sort_unstable();
                assert_eq!(a, b);
            }
        }
    }

    #[test]
    fn ranges() {
        let r = [0.2, 0.3, 0.5, 0.7];
        assert_eq!(range_alpha(r, 0.1), 0.0);
        assert!((range_alpha(r, 0.25) - 0.5).abs() < 1e-6);
        assert_eq!(range_alpha(r, 0.4), 1.0);
        assert!((range_alpha(r, 0.6) - 0.5).abs() < 1e-6);
        assert_eq!(range_alpha(r, 0.8), 0.0);
        assert_eq!(range_alpha([0.0, 0.0, 1.0, 1.0], 0.0), 1.0);
    }
}
