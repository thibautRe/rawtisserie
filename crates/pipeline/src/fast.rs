//! A RAW file's fast copy (roadmap 10.4, "Fast mode" in the app): its mosaic binned
//! and coded in a few MB, which a phone or a slow connection downloads instead of the
//! original's tens, to edit until the original is there ("High-res mode").
//!
//! Each photosite of the copy is the mean of the `block × block` photosites of its
//! colour in a `2·block × 2·block` cell, so it stays a Bayer mosaic the pipeline
//! develops (demosaic, white balance, highlights), from what decoding read of the file
//! ([`PhotoHeader`]: levels, matrices, orientation, metadata and the lens profile, which
//! a DNG would lose with the maker notes). A cell is saturated when its mean is, as
//! renders bin the original (one clipped photosite making its cell white tinted bright
//! skies with that colour). Decoded, the copy keeps the original's size ([`Source::Fast`]): every
//! photosite reads its cell's value, so what's placed on the sensor (crops, masks, lens
//! correction, spatial settings in full-resolution pixels) is the original's, and the
//! cells at the edges, smaller, cover exactly what the original's do.
//!
//! The samples are coded on a square-root curve, which spends its steps as shot noise
//! grows, from [`OFFSET`] below black (noise keeps both sides of black) to saturation,
//! in [`BITS`] bits; then predicted from their colour's neighbours (LOCO-I's median
//! predictor), the residuals' low and high bytes as two planes, deflated. The spike
//! (roadmap 10.4) rendered it against the original: at 10 bits it can't be told from
//! the binned mosaic, even pushed +4 EV; at 8 the pushed shadows posterise.
//!
//! Only Bayer mosaics read from a RAW file have one: not images, X-Trans (whose pattern
//! doesn't bin in 2 × 2 cells), denoised photos, or files small enough already
//! ([`block`] below 2).

use std::io::{Read, Write};

use crate::decode::{Layout, PhotoHeader, RawPhoto, Source};
use crate::{Error, Result};

const MAGIC: &[u8; 8] = b"RTFAST1\0";
/// Long side the copy has at least: as much as a desktop's render takes (a copy smaller
/// than the render shows softer fine detail).
pub const LONG_SIDE: usize = 2400;
/// Bits per sample of the curve.
pub const BITS: u32 = 10;
/// Normalised level below black the curve starts at.
const OFFSET: f32 = 0.005;

/// Whether `bytes` are a fast copy.
pub fn is_fast(bytes: &[u8]) -> bool {
    bytes.starts_with(MAGIC)
}

/// Side of the cells' blocks for a photo of this size: the largest that keeps
/// [`LONG_SIDE`]; 1 when a copy would gain nothing.
pub fn block(width: usize, height: usize) -> usize {
    (width.max(height) / LONG_SIDE).max(1)
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct FastHeader {
    #[serde(flatten)]
    photo: PhotoHeader,
    block: usize,
    cols: usize,
    rows: usize,
    bits: u32,
    offset: f32,
}

/// The photo's fast copy, or `None` when it can't have one (see the module's docs).
pub fn encode(photo: &RawPhoto) -> Option<Vec<u8>> {
    let Layout::Mosaic(cfa) = &photo.layout else { return None };
    if cfa.width != 2 || cfa.height != 2 || !matches!(photo.source, Source::Sensor { .. }) {
        return None;
    }
    let block = block(photo.width, photo.height);
    if block < 2 {
        return None;
    }
    let (cols, rows) = (photo.width.div_ceil(2 * block) * 2, photo.height.div_ceil(2 * block) * 2);
    let max = (1u32 << BITS) - 1;
    let mut codes = vec![0u16; cols * rows];
    for row in 0..rows {
        let (cy, dy) = (row / 2, row % 2);
        for col in 0..cols {
            let (cx, dx) = (col / 2, col % 2);
            let (mut sum, mut n) = (0.0f32, 0u32);
            for i in 0..block {
                let y = 2 * (cy * block + i) + dy;
                if y >= photo.height {
                    break;
                }
                for j in 0..block {
                    let x = 2 * (cx * block + j) + dx;
                    if x >= photo.width {
                        break;
                    }
                    sum += photo.sample_unclamped(x, y, 0);
                    n += 1;
                }
            }
            // A cell with no photosite of this colour (an odd edge) is never read.
            let v = if n > 0 { sum / n as f32 } else { 0.0 };
            codes[row * cols + col] = to_code(v, max);
        }
    }

    let header = FastHeader { photo: photo.header(cfa), block, cols, rows, bits: BITS, offset: OFFSET };
    let json = serde_json::to_vec(&header).ok()?;
    let mut out = Vec::with_capacity(16 + json.len() + cols * rows * 2 / 3);
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&[0; 4]);
    out.extend_from_slice(&json);
    let mut deflate = flate2::write::DeflateEncoder::new(out, flate2::Compression::new(LEVEL));
    deflate.write_all(&planes(&residuals(&codes, cols))).ok()?;
    deflate.finish().ok()
}

/// Deflate's level: higher ones gain ~1 % for several times the time.
const LEVEL: u32 = 3;

/// A photo from a fast copy's bytes.
pub fn decode(bytes: &[u8]) -> Result<RawPhoto> {
    let bad = |why: &str| Error::Decode(format!("fast copy: {why}"));
    if bytes.len() < 16 || !is_fast(bytes) {
        return Err(bad("not one"));
    }
    let len = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
    let json = bytes.get(16..16 + len).ok_or_else(|| bad("truncated header"))?;
    let h: FastHeader = serde_json::from_slice(json).map_err(|e| bad(&e.to_string()))?;
    let (width, height) = h.photo.size();
    let (block, cols, rows) = (h.block, h.cols, h.rows);
    if block < 1
        || h.bits == 0
        || h.bits > 16
        || width == 0
        || height == 0
        || cols != width.div_ceil(2 * block) * 2
        || rows != height.div_ceil(2 * block) * 2
    {
        return Err(bad("wrong size"));
    }
    let n = cols * rows;
    let mut data = Vec::with_capacity(2 * n);
    flate2::read::DeflateDecoder::new(&bytes[16 + len..])
        .take(2 * n as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|e| bad(&e.to_string()))?;
    if data.len() != 2 * n {
        return Err(bad("wrong size"));
    }
    let max = (1u32 << h.bits) - 1;
    let values: Vec<f32> = (0..=max).map(|c| from_code(c, max, h.offset)).collect();
    let codes = unpredict(&data[..n], &data[n..], cols);
    let samples = codes.iter().map(|&c| values[(c as u32).min(max) as usize]).collect();
    Ok(h.photo.into_photo(Source::Fast { block, cols, samples }))
}

fn to_code(v: f32, max: u32) -> u16 {
    let t = ((v + OFFSET) / (1.0 + OFFSET)).clamp(0.0, 1.0);
    (t.sqrt() * max as f32).round() as u16
}

fn from_code(code: u32, max: u32, offset: f32) -> f32 {
    let t = code as f32 / max as f32;
    t * t * (1.0 + offset) - offset
}

/// LOCO-I's median predictor, from the same colour's neighbours (two photosites away):
/// left `a`, up `b`, up-left `c`.
#[inline]
fn predict(codes: &[u16], i: usize, x: usize, y: usize, cols: usize) -> i32 {
    let at = |j: usize| codes[j] as i32;
    let a = if x >= 2 {
        at(i - 2)
    } else if y >= 2 {
        at(i - 2 * cols)
    } else {
        0
    };
    let b = if y >= 2 { at(i - 2 * cols) } else { a };
    let c = if x >= 2 && y >= 2 { at(i - 2 * cols - 2) } else { a };
    if c >= a.max(b) {
        a.min(b)
    } else if c <= a.min(b) {
        a.max(b)
    } else {
        a + b - c
    }
}

/// Each code's residual from its prediction, zigzagged (0, −1, 1, −2… → 0, 1, 2, 3…).
fn residuals(codes: &[u16], cols: usize) -> Vec<u16> {
    let mut out = vec![0u16; codes.len()];
    for (i, r) in out.iter_mut().enumerate() {
        let d = codes[i] as i32 - predict(codes, i, i % cols, i / cols, cols);
        *r = if d >= 0 { 2 * d } else { -2 * d - 1 } as u16;
    }
    out
}

/// The residuals' low bytes, then their high bytes: each plane compresses better alone.
fn planes(residuals: &[u16]) -> Vec<u8> {
    let mut out = Vec::with_capacity(residuals.len() * 2);
    out.extend(residuals.iter().map(|&r| r as u8));
    out.extend(residuals.iter().map(|&r| (r >> 8) as u8));
    out
}

fn unpredict(low: &[u8], high: &[u8], cols: usize) -> Vec<u16> {
    let mut codes = vec![0u16; low.len()];
    for i in 0..codes.len() {
        let r = low[i] as i32 | (high[i] as i32) << 8;
        let d = if r & 1 == 0 { r / 2 } else { -(r + 1) / 2 };
        codes[i] = (predict(&codes, i, i % cols, i / cols, cols) + d).clamp(0, u16::MAX as i32) as u16;
    }
    codes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn residuals_round_trip() {
        let cols = 12;
        let codes: Vec<u16> = (0..cols * 8).map(|i| ((i * 7919) % 1024) as u16).collect();
        let p = planes(&residuals(&codes, cols));
        let n = codes.len();
        assert_eq!(unpredict(&p[..n], &p[n..], cols), codes);
    }

    #[test]
    fn the_curve_keeps_black_saturation_and_order() {
        let max = (1 << BITS) - 1;
        assert!(from_code(to_code(0.0, max) as u32, max, OFFSET).abs() < 1e-4);
        assert!(from_code(to_code(-0.004, max) as u32, max, OFFSET) < 0.0, "below black stays below");
        assert_eq!(from_code(to_code(1.0, max) as u32, max, OFFSET), 1.0);
        let mut last = -1.0;
        for c in 0..=max {
            let v = from_code(c, max, OFFSET);
            assert!(v > last);
            last = v;
        }
    }

    #[test]
    fn blocks_aim_at_the_long_side() {
        assert_eq!(block(7952, 5304), 3); // 42 MP: 2,650 px
        assert_eq!(block(9504, 6336), 3); // 61 MP: 3,168 px
        assert_eq!(block(6048, 4024), 2); // 24 MP: 3,024 px
        assert_eq!(block(5472, 3648), 2); // 20 MP: 2,736 px
        assert_eq!(block(4000, 3000), 1); // small: none
    }
}
