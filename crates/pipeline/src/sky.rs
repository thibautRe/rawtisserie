//! Sky maps (roadmap 4.23): how likely each part of a photo is sky, 0 … 1, a kind of
//! photo map ([`crate::maps`]) that masks' sky parts select a range of
//! (`params::PartKind::Sky`). Its net is xiongzhu666's U²-Net sky segmentation
//! (`skyseg`, MIT), at [`MODEL_SIDE`] square: the photo upright, stretched to it.
//!
//! Its answer is a probability, kept as it is ([`from_probability`]): stretching it per
//! photo, as its demo does, would find sky in a photo without any.

use crate::decode::Orient;
use crate::maps::{MapKind, PhotoMap};

/// The net's input and output: a square this many pixels on a side.
pub const MODEL_SIDE: usize = 320;

/// The map from the net's answer for a photo: `probability` over `width × height`
/// (upright, 1 sky), turned into the sensor frame by undoing `orient`.
pub fn from_probability(probability: &[f32], width: usize, height: usize, orient: Orient) -> PhotoMap {
    PhotoMap::from_upright(MapKind::Sky, width, height, orient, |i| {
        let p = probability[i];
        if p.is_finite() { p } else { 0.0 }
    })
}

/// The colours the sky's probability is shown in, 0 to 1, evenly spaced: the mask
/// editor's sky track draws the same (`masks.ts`).
pub const COLORS: [[u8; 3]; 2] = [[0x3a, 0x34, 0x2c], [0x7f, 0xbf, 0xff]];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::maps::LEVELS;

    #[test]
    fn probabilities_are_kept_as_they_are() {
        let m = from_probability(&[0.0, 0.5, 1.0, f32::NAN, 2.0, -1.0], 3, 2, Orient::default());
        assert_eq!(m.values, vec![0, 512, LEVELS - 1, 0, LEVELS - 1, 0]);
        assert_eq!(m.kind, MapKind::Sky);
    }
}
