//! Raw denoise's output kept as a file (roadmap 3.12), to open again with the RAW file
//! instead of denoising again: the denoised mosaic at full strength, so any strength is
//! a blend with the original ([`super::blend`]).
//!
//! Each tile of the grid ([`super::tiles`]) is quantised at a step that follows the
//! photo's noise, σ/[`STEPS_PER_SIGMA`], σ from the camera's noise profile at the
//! original's value (which the reader has, and the file carries the profile, so a new
//! database can't change what it reads): an error of at most σ/4, an RMS of σ/7, which
//! renders can't show (the spike in the roadmap: σ/1 shows a little). Then whichever is
//! smaller of two codings:
//! - the residual, `original − denoised`: best where the noise is small against the
//!   photo's detail (low ISO);
//! - the denoised mosaic predicted from its decoded neighbours of the same colour
//!   (LOCO-I's median predictor), its prediction's error quantised: best where the noise
//!   was large, since a denoised photo is smooth (high ISO).
//!
//! Both entropy-coded ([`crate::rans`]), a context per colour and size of the same-colour
//! left and up neighbours' values. A 42 MP photo is 8–15 MB at ISO 3200–32000, a fifth
//! to a third of its RAW file.
//!
//! The file: [`MAGIC`], the JSON header's length (u32, then 4 zero bytes), the header
//! (padded to 8 bytes), then each tile's stream in the header's order.

use serde::{Deserialize, Serialize};

use super::NoiseProfile;
use crate::decode::{Layout, RawPhoto};
use crate::image::Region;
use crate::rans;
use crate::{Error, Result};

const MAGIC: &[u8; 8] = b"RTDN2\0\0\0";
/// The quantisation step is σ divided by this.
pub const STEPS_PER_SIGMA: f32 = 2.0;
/// The smallest σ a step is taken from (a profile with no read noise, at black).
const SIGMA_FLOOR: f32 = 1.0 / 65536.0;
/// Contexts per colour: buckets of the neighbours' values.
const BUCKETS: usize = 8;
const CONTEXTS: usize = 3 * BUCKETS;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    /// What made it: [`crate::pipeline::DenoiseKey::stem`].
    key: String,
    width: usize,
    height: usize,
    /// The RAW file's [`fingerprint`]: another photo of the same size isn't this one's.
    fingerprint: String,
    steps_per_sigma: f32,
    /// The noise profile's `a` and `b`, as `f32` bits.
    a: [u32; 3],
    b: [u32; 3],
    tiles: Vec<TileHeader>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TileHeader {
    x: usize,
    y: usize,
    width: usize,
    height: usize,
    coding: Coding,
    /// Its stream's length in bytes.
    len: usize,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
enum Coding {
    Residual,
    Prediction,
}

/// A kept file read back: what made it, and each tile's denoised values at full strength.
pub struct Kept {
    pub key: String,
    pub tiles: Vec<(Region, Vec<f32>)>,
}

/// The file for `tiles` (every tile of the grid, each its region's denoised values at
/// full strength, row by row), made with `key`. `None` if the photo isn't a mosaic or
/// a tile is missing.
pub fn encode(original: &RawPhoto, profile: &NoiseProfile, key: &str, tiles: &[(Region, &[f32])]) -> Option<Vec<u8>> {
    let Layout::Mosaic(_) = &original.layout else { return None };
    let grid = super::tiles(original.width, original.height);
    let mut streams = Vec::with_capacity(grid.len());
    let mut headers = Vec::with_capacity(grid.len());
    for core in grid {
        let (_, values) = tiles.iter().find(|(r, _)| *r == core)?;
        if values.len() != core.width * core.height {
            return None;
        }
        let tile = Tile::new(original, profile, STEPS_PER_SIGMA, core)?;
        let residual = rans::encode(&tile.residual(values), CONTEXTS, |s, i| tile.context(s, i));
        let predicted = rans::encode(&tile.prediction(values), CONTEXTS, |s, i| tile.context(s, i));
        let (coding, stream) = if predicted.len() < residual.len() {
            (Coding::Prediction, predicted)
        } else {
            (Coding::Residual, residual)
        };
        headers.push(TileHeader {
            x: core.x,
            y: core.y,
            width: core.width,
            height: core.height,
            coding,
            len: stream.len(),
        });
        streams.push(stream);
    }
    let header = Header {
        key: key.to_string(),
        width: original.width,
        height: original.height,
        fingerprint: fingerprint(original),
        steps_per_sigma: STEPS_PER_SIGMA,
        a: profile.a.map(f32::to_bits),
        b: profile.b.map(f32::to_bits),
        tiles: headers,
    };
    let json = serde_json::to_vec(&header).ok()?;
    let padded = json.len().next_multiple_of(8);
    let mut out = Vec::with_capacity(16 + padded + streams.iter().map(Vec::len).sum::<usize>());
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(padded as u32).to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&json);
    out.resize(16 + padded, b' ');
    for s in streams {
        out.extend_from_slice(&s);
    }
    Some(out)
}

/// Whether `bytes` are a kept file.
pub fn is_kept(bytes: &[u8]) -> bool {
    bytes.starts_with(MAGIC)
}

/// A kept file's key, without decoding it.
pub fn key(bytes: &[u8]) -> Result<String> {
    Ok(header(bytes)?.0.key)
}

fn header(bytes: &[u8]) -> Result<(Header, usize)> {
    let bad = |why: &str| Error::Decode(format!("kept denoise: {why}"));
    if bytes.len() < 16 || !is_kept(bytes) {
        return Err(bad("not one"));
    }
    let len = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    let json = bytes.get(16..16 + len).ok_or_else(|| bad("truncated header"))?;
    let h: Header = serde_json::from_slice(json).map_err(|e| bad(&e.to_string()))?;
    Ok((h, 16 + len))
}

/// Reads a kept file with the RAW file it was made from.
pub fn decode(original: &RawPhoto, bytes: &[u8]) -> Result<Kept> {
    let bad = |why: &str| Error::Decode(format!("kept denoise: {why}"));
    let (h, mut pos) = header(bytes)?;
    if (h.width, h.height) != (original.width, original.height) || h.fingerprint != fingerprint(original) {
        return Err(bad("made from another photo"));
    }
    if !(h.steps_per_sigma.is_finite() && h.steps_per_sigma > 0.0) {
        return Err(bad("no step"));
    }
    let grid = super::tiles(original.width, original.height);
    let regions: Vec<Region> =
        h.tiles.iter().map(|t| Region { x: t.x, y: t.y, width: t.width, height: t.height }).collect();
    if regions != grid {
        return Err(bad("not the grid's tiles"));
    }
    let profile = NoiseProfile { a: h.a.map(f32::from_bits), b: h.b.map(f32::from_bits), matched: true };
    let mut tiles = Vec::with_capacity(grid.len());
    for (t, core) in h.tiles.iter().zip(grid) {
        let end = pos.checked_add(t.len).filter(|&e| e <= bytes.len()).ok_or_else(|| bad("truncated"))?;
        let tile = Tile::new(original, &profile, h.steps_per_sigma, core).ok_or_else(|| bad("not a mosaic"))?;
        let n = core.width * core.height;
        let symbols = rans::decode(&bytes[pos..end], n, CONTEXTS, |s, i| tile.context(s, i))?;
        pos = end;
        let values = match t.coding {
            Coding::Residual => tile.undo_residual(&symbols),
            Coding::Prediction => tile.undo_prediction(&symbols),
        };
        tiles.push((core, values));
    }
    if pos != bytes.len() {
        return Err(bad("trailing bytes"));
    }
    Ok(Kept { key: h.key, tiles })
}

/// A hash of the RAW file's samples at 64 places spread over the sensor (FNV-1a of
/// their bits), as hex: tells photos of the same size apart.
fn fingerprint(photo: &RawPhoto) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for i in 0..64usize {
        // A low-discrepancy walk over the sensor.
        let x = (i * 2_654_435_761) % photo.width.max(1);
        let y = (i * 40_503 + i * i * 97) % photo.height.max(1);
        for b in photo.sample_unclamped(x, y, 0).to_bits().to_le_bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x0100_0000_01b3);
        }
    }
    format!("{h:016x}")
}

/// A tile's original samples, colours and quantisation steps.
struct Tile {
    width: usize,
    colors: Vec<u8>,
    original: Vec<f32>,
    steps: Vec<f32>,
}

impl Tile {
    fn new(photo: &RawPhoto, profile: &NoiseProfile, steps_per_sigma: f32, core: Region) -> Option<Tile> {
        let Layout::Mosaic(cfa) = &photo.layout else { return None };
        let n = core.width * core.height;
        let (mut colors, mut original, mut steps) =
            (Vec::with_capacity(n), Vec::with_capacity(n), Vec::with_capacity(n));
        for y in core.y..core.bottom() {
            for x in core.x..core.right() {
                let c = photo.color_at(cfa, x, y);
                let o = photo.sample_unclamped(x, y, 0);
                let var = profile.a[c] * o.max(0.0) + profile.b[c];
                colors.push(c as u8);
                original.push(o);
                steps.push(var.max(0.0).sqrt().max(SIGMA_FLOOR) / steps_per_sigma);
            }
        }
        Some(Tile { width: core.width, colors, original, steps })
    }

    /// The context of symbol `i`: its colour, and the size of its same-colour left and up
    /// neighbours' symbols.
    fn context(&self, symbols: &[u32], i: usize) -> usize {
        let w = self.width;
        let (x, y) = (i % w, i / w);
        let left = if x >= 2 { symbols[i - 2] } else { 0 };
        let up = if y >= 2 { symbols[i - 2 * w] } else { 0 };
        let bucket = match left + up {
            0 => 0,
            1 => 1,
            2 => 2,
            3..=4 => 3,
            5..=8 => 4,
            9..=16 => 5,
            17..=32 => 6,
            _ => 7,
        };
        self.colors[i] as usize * BUCKETS + bucket
    }

    fn residual(&self, denoised: &[f32]) -> Vec<u32> {
        (0..denoised.len()).map(|i| rans::zigzag(quantise((self.original[i] - denoised[i]) / self.steps[i]))).collect()
    }

    fn undo_residual(&self, symbols: &[u32]) -> Vec<f32> {
        (0..symbols.len()).map(|i| self.original[i] - rans::unzigzag(symbols[i]) as f32 * self.steps[i]).collect()
    }

    /// Prediction errors quantised, each prediction made from what the decoder will have
    /// decoded (so errors don't build up).
    fn prediction(&self, denoised: &[f32]) -> Vec<u32> {
        let mut rec = vec![0f32; denoised.len()];
        let mut out = Vec::with_capacity(denoised.len());
        for i in 0..denoised.len() {
            let p = predict(&rec, i, self.width);
            let q = quantise((denoised[i] - p) / self.steps[i]);
            rec[i] = p + q as f32 * self.steps[i];
            out.push(rans::zigzag(q));
        }
        out
    }

    fn undo_prediction(&self, symbols: &[u32]) -> Vec<f32> {
        let mut rec = vec![0f32; symbols.len()];
        for i in 0..symbols.len() {
            let p = predict(&rec, i, self.width);
            rec[i] = p + rans::unzigzag(symbols[i]) as f32 * self.steps[i];
        }
        rec
    }
}

/// To the nearest integer, within what a symbol holds (`as` saturates, NaN gives 0).
fn quantise(v: f32) -> i32 {
    (v.round() as i32).clamp(-(1 << 30), 1 << 30)
}

/// LOCO-I's median predictor from the same colour's neighbours, two photosites away
/// (left `a`, up `b`, up-left `c`) within the tile.
fn predict(v: &[f32], i: usize, w: usize) -> f32 {
    let (x, y) = (i % w, i / w);
    let a = if x >= 2 {
        v[i - 2]
    } else if y >= 2 {
        v[i - 2 * w]
    } else {
        0.0
    };
    let b = if y >= 2 { v[i - 2 * w] } else { a };
    let c = if x >= 2 && y >= 2 { v[i - 2 * w - 2] } else { a };
    if c >= a.max(b) {
        a.min(b)
    } else if c <= a.min(b) {
        a.max(b)
    } else {
        a + b - c
    }
}
