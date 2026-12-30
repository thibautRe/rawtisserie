//! Depth maps (roadmap 4.23): how far each part of a photo is, from near (0) to far (1),
//! a kind of photo map ([`crate::maps`]) that masks' depth parts select a range of
//! (`params::PartKind::Depth`). Its net is Distill-Any-Depth Small.
//!
//! The net sees the photo upright, [`MODEL_SHORT_SIDE`] pixels on its short side, and
//! answers relative inverse depth. [`from_nearness`] turns that around, from near to
//! far, between the 1st and 99th percentiles (the net's scale and offset mean nothing).

use crate::decode::Orient;
use crate::maps::{MapKind, PhotoMap};

/// The net's input: the photo's short side, in pixels (a multiple of [`PATCH`]).
pub const MODEL_SHORT_SIDE: usize = 770;
/// The net's patches: its input's sides are multiples of this.
pub const PATCH: usize = 14;
/// The nearness percentiles that become near (0) and far (1).
const PERCENTILES: (f32, f32) = (0.01, 0.99);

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

/// The map from the net's answer for a photo: `nearness` over `width × height`
/// (upright, larger nearer), turned into the sensor frame by undoing `orient`.
pub fn from_nearness(nearness: &[f32], width: usize, height: usize, orient: Orient) -> Result<PhotoMap, String> {
    let mut sorted: Vec<f32> = nearness.iter().copied().filter(|v| v.is_finite()).collect();
    if sorted.is_empty() {
        return Err("no finite values".into());
    }
    sorted.sort_unstable_by(f32::total_cmp);
    let at = |q: f32| sorted[((sorted.len() - 1) as f32 * q).round() as usize];
    let (near_lo, near_hi) = (at(PERCENTILES.0), at(PERCENTILES.1));
    let span = (near_hi - near_lo).max(f32::EPSILON);
    Ok(PhotoMap::from_upright(MapKind::Depth, width, height, orient, |i| {
        let n = nearness[i];
        let n = if n.is_finite() { n } else { near_lo };
        1.0 - ((n - near_lo) / span).clamp(0.0, 1.0)
    }))
}

/// The colours depth is shown in, near (0) to far (1), evenly spaced: the mask editor's
/// depth track draws the same (`masks.ts`).
pub const COLORS: [[u8; 3]; 3] = [[0xff, 0xf0, 0xc0], [0xd0, 0x70, 0x3a], [0x26, 0x30, 0x4f]];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::LEVELS;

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
    fn near_is_zero_and_far_one() {
        let m = from_nearness(&ramp(10, 10), 10, 10, Orient::default()).unwrap();
        // The nearest (largest nearness) is at the bottom right.
        assert_eq!(m.values[99], 0);
        assert_eq!(m.values[0], LEVELS - 1);
        assert!(m.at(0.99, 0.99) < 0.05 && m.at(0.01, 0.01) > 0.95);
        assert_eq!(m.kind, MapKind::Depth);
    }
}
