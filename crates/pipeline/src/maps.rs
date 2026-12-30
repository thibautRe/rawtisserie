//! Photo maps (roadmap 4.23): what a neural net measured of a photo, a value from 0 to 1
//! on a grid over the sensor frame, which masks' map parts select a range of
//! (`params::PartKind::Depth`, `Sky`). Each kind has its net and its reading
//! ([`MapKind`]: [`crate::depth`] from near to far, [`crate::sky`] the sky's
//! probability). Estimated once per photo, outside the pipeline (in the browser, or by
//! onnxruntime on the server), so like the focus map a map is a property of the capture,
//! not of a recipe, placed on a version's output by the same `SensorMapping` as shapes.
//!
//! The nets see the photo upright, as a new import develops it but without lens
//! correction ([`model_image`]); their answers are turned into the sensor frame (the base
//! image, before orientation) by undoing the orientation ([`PhotoMap::from_upright`]).
//!
//! Stored as [`PhotoMap::to_bytes`]: the kind's magic (`RTDEPTH1`, `RTSKYMP1`), width
//! and height (little-endian u32), then the values ([`LEVELS`] of them: the nets are a
//! few percent off, finer means nothing) as residuals from the left neighbour (the one
//! above for the first column), wrapping u16, their low and high bytes as two planes,
//! deflated: a few hundred KB at most.

use std::io::{Read, Write};
use std::rc::Rc;

use serde::{Deserialize, Serialize};

use crate::decode::Orient;
use crate::image::Rgba8;

/// The values, from 0 to `LEVELS - 1`.
pub const LEVELS: u16 = 1024;
const TOP: f32 = (LEVELS - 1) as f32;
/// ImageNet's mean and standard deviation, which every net's input is normalised by.
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];
/// The largest side a stored map may have.
pub const MAX_SIDE: usize = 1 << 14;

/// What a map measures.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MapKind {
    /// How far each part is, 0 nearest … 1 farthest ([`crate::depth`]).
    Depth,
    /// How likely each part is sky, 0 … 1 ([`crate::sky`]).
    Sky,
}

impl MapKind {
    pub const ALL: [MapKind; 2] = [MapKind::Depth, MapKind::Sky];

    fn magic(self) -> &'static [u8; 8] {
        match self {
            MapKind::Depth => b"RTDEPTH1",
            MapKind::Sky => b"RTSKYMP1",
        }
    }

    /// Its name in JSON (and JS).
    pub fn name(self) -> &'static str {
        match self {
            MapKind::Depth => "depth",
            MapKind::Sky => "sky",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|k| k.name() == name)
    }

    /// The size of its net's input for an upright image of `width × height`.
    pub fn model_size(self, width: usize, height: usize) -> (usize, usize) {
        match self {
            MapKind::Depth => crate::depth::model_size(width, height),
            MapKind::Sky => (crate::sky::MODEL_SIDE, crate::sky::MODEL_SIDE),
        }
    }

    /// The colours its values are shown in, 0 … 1, evenly spaced: the mask editor's
    /// tracks draw the same (`masks.ts`).
    pub fn colors(self) -> &'static [[u8; 3]] {
        match self {
            MapKind::Depth => &crate::depth::COLORS,
            MapKind::Sky => &crate::sky::COLORS,
        }
    }

    /// The colour of value `v` (0 … 1), between [`colors`](Self::colors).
    pub fn color(self, v: f32) -> [u8; 3] {
        let colors = self.colors();
        let t = v.clamp(0.0, 1.0) * (colors.len() - 1) as f32;
        let i = (t as usize).min(colors.len() - 2);
        let f = t - i as f32;
        let (a, b) = (colors[i], colors[i + 1]);
        std::array::from_fn(|c| (f32::from(a[c]) * (1.0 - f) + f32::from(b[c]) * f).round() as u8)
    }
}

/// A net's input made from a render of the photo (upright): its size, then RGB planes
/// normalised by ImageNet's statistics, `(1, 3, height, width)`.
#[derive(Clone, Debug)]
pub struct ModelInput {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<f32>,
}

/// A net's input from `img` (sRGB, upright), resampled bilinearly to `width × height`
/// (stretched, if the net takes another shape).
pub fn model_image(img: &Rgba8, width: usize, height: usize) -> ModelInput {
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

/// A photo's map, 0 … 1, on a grid over the sensor frame.
#[derive(Clone, Debug, PartialEq)]
pub struct PhotoMap {
    pub kind: MapKind,
    pub width: usize,
    pub height: usize,
    /// Row-major, 0 … `LEVELS − 1`.
    pub values: Vec<u16>,
    /// What tells maps apart in cache keys: a hash of the kind and values (never 0).
    pub fingerprint: u64,
}

impl PhotoMap {
    pub(crate) fn new(kind: MapKind, width: usize, height: usize, values: Vec<u16>) -> Self {
        // FNV-1a: maps differ everywhere, any hash tells them apart.
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        let head = [kind as u16, width as u16, height as u16];
        for v in head.iter().skip(usize::from(kind == MapKind::Depth)).chain(&values) {
            for b in v.to_le_bytes() {
                h = (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
            }
        }
        Self { kind, width, height, values, fingerprint: h.max(1) }
    }

    /// The map of `kind` from an upright grid of `width × height` values (`value`
    /// gives each, 0 … 1), turned into the sensor frame by undoing `orient`.
    pub(crate) fn from_upright(
        kind: MapKind,
        width: usize,
        height: usize,
        orient: Orient,
        value: impl Fn(usize) -> f32,
    ) -> Self {
        let (mw, mh) = if orient.swaps_axes() { (height, width) } else { (width, height) };
        let mut values = vec![0u16; mw * mh];
        for my in 0..mh {
            for mx in 0..mw {
                let (ux, uy) = upright(orient, mx, my, mw, mh);
                values[my * mw + mx] = (value(uy * width + ux).clamp(0.0, 1.0) * TOP).round() as u16;
            }
        }
        Self::new(kind, mw, mh, values)
    }

    /// The map from its net's answer for a photo: `values` over `width × height`
    /// (upright), read as the kind reads it ([`crate::depth::from_nearness`],
    /// [`crate::sky::from_probability`]).
    pub fn from_net(
        kind: MapKind,
        values: &[f32],
        width: usize,
        height: usize,
        orient: Orient,
    ) -> Result<Self, String> {
        if width == 0 || height == 0 || values.len() != width * height {
            return Err(format!("{} values for {width} × {height}", values.len()));
        }
        match kind {
            MapKind::Depth => crate::depth::from_nearness(values, width, height, orient),
            MapKind::Sky => Ok(crate::sky::from_probability(values, width, height, orient)),
        }
    }

    /// The value at the sensor position `(u, v)` (normalised, 0 … 1 across the frame),
    /// interpolated bilinearly: 0 … 1.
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
        let mut out = self.kind.magic().to_vec();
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

    /// A stored map, of whichever kind its magic says.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, String> {
        let header = 16;
        let kind = MapKind::ALL
            .into_iter()
            .find(|k| bytes.len() >= header && &bytes[..8] == k.magic())
            .ok_or("not a photo map")?;
        let word = |i: usize| u32::from_le_bytes(bytes[i..i + 4].try_into().expect("4 bytes")) as usize;
        let (width, height) = (word(8), word(12));
        if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
            return Err(format!("a {} map of {width} × {height}", kind.name()));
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
            return Err(format!("{} values out of range", kind.name()));
        }
        Ok(Self::new(kind, width, height, values))
    }
}

/// The photo's maps a developer has, by kind.
#[derive(Clone, Debug, Default)]
pub struct PhotoMaps {
    depth: Option<Rc<PhotoMap>>,
    sky: Option<Rc<PhotoMap>>,
}

impl PhotoMaps {
    fn slot(&mut self, kind: MapKind) -> &mut Option<Rc<PhotoMap>> {
        match kind {
            MapKind::Depth => &mut self.depth,
            MapKind::Sky => &mut self.sky,
        }
    }

    pub fn get(&self, kind: MapKind) -> Option<&Rc<PhotoMap>> {
        match kind {
            MapKind::Depth => self.depth.as_ref(),
            MapKind::Sky => self.sky.as_ref(),
        }
    }

    /// Set (or, with `None`, drop) the map of `kind`.
    pub fn set(&mut self, kind: MapKind, map: Option<PhotoMap>) {
        *self.slot(kind) = map.map(Rc::new);
    }

    /// Its [`PhotoMap::fingerprint`], 0 without one: what map parts' keys hold.
    pub fn fingerprint(&self, kind: MapKind) -> u64 {
        self.get(kind).map_or(0, |m| m.fingerprint)
    }

    /// Every kind's fingerprint ([`fingerprint`](Self::fingerprint)), in `MapKind` order.
    pub fn fingerprints(&self) -> MapFingerprints {
        MapFingerprints(MapKind::ALL.map(|k| self.fingerprint(k)))
    }
}

/// The fingerprints of a developer's maps, by kind (0: none): what map parts read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct MapFingerprints(pub [u64; 2]);

impl MapFingerprints {
    pub fn of(self, kind: MapKind) -> u64 {
        self.0[kind as usize]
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

/// A map range's alpha at value `v`: 0 below `a`, rising to 1 at `b`, 1 up to `c`,
/// falling to 0 at `d` (like the mask's other ranges).
pub fn range_alpha(r: [f32; 4], v: f32) -> f32 {
    let [a, b, c, e] = r;
    if v < a || v > e {
        0.0
    } else if v < b {
        if b > a { (v - a) / (b - a) } else { 1.0 }
    } else if v <= c {
        1.0
    } else if e > c {
        (e - v) / (e - c)
    } else {
        1.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(w: usize, h: usize) -> Vec<f32> {
        let n = (w * h) as f32;
        (0..h).flat_map(|y| (0..w).map(move |x| (y * w + x) as f32 / n)).collect()
    }

    #[test]
    fn bytes_round_trip_with_their_kind() {
        for kind in MapKind::ALL {
            let m = PhotoMap::from_net(kind, &ramp(5, 3), 5, 3, Orient::default()).unwrap();
            let back = PhotoMap::from_bytes(&m.to_bytes()).unwrap();
            assert_eq!(back, m);
            assert_eq!(back.kind, kind);
        }
        assert!(PhotoMap::from_bytes(b"RTDEPTH0\0\0\0\0\0\0\0\0").is_err());
        assert!(PhotoMap::from_bytes(b"RTSKY").is_err());
    }

    #[test]
    fn kinds_tell_maps_apart() {
        let values = vec![100u16; 6];
        let depth = PhotoMap::new(MapKind::Depth, 3, 2, values.clone());
        let sky = PhotoMap::new(MapKind::Sky, 3, 2, values);
        assert_ne!(depth.fingerprint, sky.fingerprint);
    }

    #[test]
    fn depth_fingerprints_stay_as_before() {
        // Depth maps were hashed without their kind: keys of cached planes stay.
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for v in [3u16, 2, 7, 7, 7, 7, 7, 7] {
            for b in v.to_le_bytes() {
                h = (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3);
            }
        }
        assert_eq!(PhotoMap::new(MapKind::Depth, 3, 2, vec![7; 6]).fingerprint, h.max(1));
    }

    #[test]
    fn orientation_is_undone() {
        // An upright 3 × 2 answer for a sensor turned a quarter clockwise: the sensor
        // frame is 2 × 3, and its top-left cell is the upright top-right one.
        let orient = Orient { flip: false, quarter_turns: 1 };
        let m = PhotoMap::from_net(MapKind::Sky, &ramp(3, 2), 3, 2, orient).unwrap();
        assert_eq!((m.width, m.height), (2, 3));
        let plain = PhotoMap::from_net(MapKind::Sky, &ramp(3, 2), 3, 2, Orient::default()).unwrap();
        assert_eq!(m.values[0], plain.values[2]);
        for flip in [false, true] {
            for quarter_turns in 0..4 {
                let m = PhotoMap::from_net(MapKind::Sky, &ramp(3, 2), 3, 2, Orient { flip, quarter_turns }).unwrap();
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

    #[test]
    fn colors_run_between_the_kinds_stops() {
        for kind in MapKind::ALL {
            let c = kind.colors();
            assert_eq!(kind.color(0.0), c[0]);
            assert_eq!(kind.color(1.0), c[c.len() - 1]);
        }
    }
}
