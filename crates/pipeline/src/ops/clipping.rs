//! Clipping indicators, painted over a rendered image (like Ansel's `overexposed.c`
//! and `rawoverexposed.c`). They are display options, not part of the recipe.
//!
//! * **Display clipping** flags pixels of the output that hit the top or bottom of
//!   the display range, measured on the 8-bit result (so exactly what is shown).
//! * **Sensor clipping** flags pixels built from saturated photosites; the mask comes
//!   from the base stage and is resampled through the geometry stage.
//!
//! The mask overlay (yellow, like Ansel's) shows where a masked instance applies; it is
//! painted under the clipping indicators.

use serde::Deserialize;

use crate::image::{Mask, Region, Rgba8};

/// What to paint over a render. The default paints nothing.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Overlays {
    pub display: Option<DisplayClipping>,
    pub sensor: bool,
    /// Diagonal stripes of this width (output pixels, may be fractional so that a
    /// reduced draft matches the full render) instead of solid colour; 0 = solid.
    pub stripes: f32,
    /// Show the mask of this module instance (by id), or what `mask_view` says of it.
    pub mask: Option<String>,
    pub mask_view: MaskView,
    /// Show what a tone curve instance reads on its input (see [`ToneCurveView`]).
    pub tone_curve: Option<ToneCurveView>,
    /// Show where one tonal range of a colour balance instance applies (see [`ToneRangeView`]).
    pub tone_range: Option<ToneRangeView>,
}

/// Where one of a colour balance instance's ranges applies, measured on its input, in
/// yellow like a mask: its weight.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneRangeView {
    /// The instance's id.
    pub id: String,
    /// 0: shadows, 1: mid-tones, 2: highlights.
    pub range: usize,
}

/// What a tone curve instance reads on its input, over its node range: black at the
/// first node, white at the last, with the pixels a node controls tinted like a mask.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneCurveView {
    /// The instance's id.
    pub id: String,
    /// With independent channels: the channel shown (0 … 2), red by default.
    pub channel: Option<usize>,
    /// The node whose pixels are tinted, if any.
    pub node: Option<usize>,
}

/// What the mask overlay shows of an instance's mask, on the instance's input.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MaskView {
    /// The whole mask, or one of its ranges alone.
    pub part: MaskPart,
    /// Which of the mask's parts `part` shows alone (an index in `params::Mask::parts`),
    /// when it's a range: by default, the first of that kind.
    pub index: Option<usize>,
    /// Instead of where it applies (in yellow), the values that part measures, in the
    /// colours of its slider's track: the image's structure along that axis.
    pub values: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaskPart {
    #[default]
    Mask,
    Luminance,
    Saturation,
    Hue,
    Red,
    Green,
    Blue,
    /// The photo's depth (roadmap 4.23): its map, or where the depth range applies. On
    /// the CPU only (`Developer::gpu_overlay` refuses it), as `Sky`.
    Depth,
    /// The photo's sky map (roadmap 4.23), or where the sky range applies.
    Sky,
}

impl MaskPart {
    /// The photo map it shows, if it's one.
    pub fn map_kind(self) -> Option<crate::maps::MapKind> {
        match self {
            MaskPart::Depth => Some(crate::maps::MapKind::Depth),
            MaskPart::Sky => Some(crate::maps::MapKind::Sky),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DisplayClipping {
    pub mode: ClipMode,
    /// Display-linear level at or above which a value is clipped.
    pub upper: f32,
    /// Display-linear level, in EV, below which a value is crushed. The default is
    /// where 8-bit sRGB rounds to 0.
    pub lower_ev: f32,
}

impl Default for DisplayClipping {
    fn default() -> Self {
        Self { mode: ClipMode::AnyChannel, upper: 0.9999, lower_ev: -12.69 }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ClipMode {
    /// Any channel out of range.
    #[default]
    AnyChannel,
    /// Luminance out of range.
    Luminance,
    /// Luminance in range but a channel out of it: colour lost to the display gamut.
    Saturation,
}

const OVER: [u8; 3] = [255, 0, 0];
const MASK: [f32; 3] = [255.0, 214.0, 0.0];
/// How much of the mask colour covers a pixel the mask fully selects: all of it, so solid
/// yellow is where the module applies fully, and the image shows through only where it
/// applies partly.
const MASK_OPACITY: f32 = 1.0;
const UNDER: [u8; 3] = [0, 64, 255];
const SENSOR: [u8; 3] = [255, 0, 255];

/// Rec.709 luma, for display-linear sRGB.
const LUMA_REC709: [f32; 3] = [0.2126, 0.7152, 0.0722];

/// Does pixel `(x, y)` belong to a stripe? `rising` picks the diagonal direction.
#[inline]
fn on_stripe(x: usize, y: usize, height: usize, stripes: f32, rising: bool) -> bool {
    if stripes <= 0.0 {
        return true;
    }
    let d = if rising { x + (height - y) } else { x + y };
    (((d as f32 + 0.5) / stripes) as usize).is_multiple_of(2)
}

fn srgb_eotf(v: f32) -> f32 {
    if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
}

/// The mask overlay's colour and opacity, for other overlays that tint like it.
pub const MASK_TINT: ([f32; 3], f32) = (MASK, MASK_OPACITY);

/// Tint `img` yellow by `values` (a mask over its pixels, 0 … 1).
pub fn paint_mask(img: &mut Rgba8, values: &[f32]) {
    debug_assert_eq!(values.len(), img.width * img.height);
    for (px, &m) in img.data.as_chunks_mut::<4>().0.iter_mut().zip(values) {
        let a = m.clamp(0.0, 1.0) * MASK_OPACITY;
        if a > 0.0 {
            for c in 0..3 {
                px[c] = (px[c] as f32 + (MASK[c] - px[c] as f32) * a + 0.5) as u8;
            }
        }
    }
}

/// Replace `img`'s pixels with `colors` (8-bit sRGB, one per pixel).
pub fn paint_colors(img: &mut Rgba8, colors: &[[u8; 3]]) {
    debug_assert_eq!(colors.len(), img.width * img.height);
    for (px, c) in img.data.as_chunks_mut::<4>().0.iter_mut().zip(colors) {
        px[..3].copy_from_slice(c);
    }
}

pub fn paint(img: &mut Rgba8, overlays: &Overlays, sensor: Option<&Mask>) {
    let whole = Region::full(img.width, img.height);
    paint_region(img, overlays, sensor, whole, img.height);
}

/// [`paint`] on `region` of a render `frame_height` pixels high: stripes line up with
/// those of the whole render.
pub fn paint_region(img: &mut Rgba8, overlays: &Overlays, sensor: Option<&Mask>, region: Region, frame_height: usize) {
    let stripes = Stripes { width: overlays.stripes, x0: region.x, y0: region.y, height: frame_height };
    if let Some(display) = &overlays.display {
        paint_display(img, display, stripes);
    }
    if let Some(mask) = sensor.filter(|_| overlays.sensor) {
        paint_sensor(img, mask, stripes);
    }
}

/// Diagonal stripes over a render, seen through an image at `(x0, y0)` of it.
#[derive(Clone, Copy)]
struct Stripes {
    /// 0 = solid colour.
    width: f32,
    x0: usize,
    y0: usize,
    /// Of the whole render.
    height: usize,
}

impl Stripes {
    /// Does pixel `(x, y)` of the image belong to a stripe? `rising` picks the diagonal direction.
    #[inline]
    fn on(&self, x: usize, y: usize, rising: bool) -> bool {
        on_stripe(self.x0 + x, self.y0 + y, self.height, self.width, rising)
    }
}

fn paint_display(img: &mut Rgba8, p: &DisplayClipping, stripes: Stripes) {
    let linear: [f32; 256] = std::array::from_fn(|i| srgb_eotf(i as f32 / 255.0));
    let lower = p.lower_ev.exp2();
    // Per-channel tests on 8-bit values: precompute the thresholds once.
    let over_u8 = (0..=255u8).find(|&v| linear[v as usize] >= p.upper).map_or(256, u16::from);
    let under_u8 = (0..=255u8).rev().find(|&v| linear[v as usize] < lower).map_or(-1, i16::from);
    let channel_over = |c: &[u8]| c.iter().any(|&v| u16::from(v) >= over_u8);
    let channel_under = |c: &[u8]| c.iter().any(|&v| i16::from(v) <= under_u8);
    let luma = |c: &[u8]| (0..3).map(|i| linear[c[i] as usize] * LUMA_REC709[i]).sum::<f32>();

    let width = img.width;
    for (i, px) in img.data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let c = &px[..3];
        // Luminance can only be out of range if a channel is.
        let colour = if !channel_over(c) && !channel_under(c) {
            None
        } else {
            let clipped = || if channel_over(c) { OVER } else { UNDER };
            match p.mode {
                ClipMode::AnyChannel => Some(clipped()),
                ClipMode::Luminance => {
                    let y = luma(c);
                    if y >= p.upper {
                        Some(OVER)
                    } else if y < lower {
                        Some(UNDER)
                    } else {
                        None
                    }
                }
                ClipMode::Saturation => {
                    let y = luma(c);
                    (y < p.upper && y >= lower).then(clipped)
                }
            }
        };
        if let Some(colour) = colour
            && stripes.on(i % width, i / width, false)
        {
            px[..3].copy_from_slice(&colour);
        }
    }
}

/// The clipping overlays of `overlays` for the GPU (`develop/gpu/`), over an image at
/// `(x0, y0)` of a render `frame_height` high: what `paint_region` paints, from the same
/// 8-bit thresholds and table, so that it paints the same pixels. `sensor`: whether
/// sensor clipping is painted (its mask comes separately).
pub fn gpu_json(
    overlays: &Overlays,
    (x0, y0): (usize, usize),
    (frame_width, frame_height): (usize, usize),
    sensor: bool,
) -> serde_json::Value {
    let display = overlays.display.as_ref().map(|p| {
        let linear: [f32; 256] = std::array::from_fn(|i| srgb_eotf(i as f32 / 255.0));
        let lower = p.lower_ev.exp2();
        let over = (0..=255u8).find(|&v| linear[v as usize] >= p.upper).map_or(256, u16::from);
        let under = (0..=255u8).rev().find(|&v| linear[v as usize] < lower).map_or(-1, i16::from);
        let mode = match p.mode {
            ClipMode::AnyChannel => 0,
            ClipMode::Luminance => 1,
            ClipMode::Saturation => 2,
        };
        serde_json::json!({
            "mode": mode, "over": over, "under": under, "upper": p.upper, "lower": lower,
            "luma": LUMA_REC709, "linear": linear.to_vec(),
        })
    });
    serde_json::json!({
        "display": display,
        "sensor": sensor && overlays.sensor,
        "stripes": overlays.stripes,
        "x0": x0, "y0": y0, "frameWidth": frame_width, "frameHeight": frame_height,
        "over": OVER, "under": UNDER, "sensorColor": SENSOR,
    })
}

fn paint_sensor(img: &mut Rgba8, mask: &Mask, stripes: Stripes) {
    debug_assert_eq!((mask.width, mask.height), (img.width, img.height));
    let width = img.width;
    for (i, px) in img.data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (x, y) = (i % width, i / width);
        if mask.get(x, y) && stripes.on(x, y, true) {
            px[..3].copy_from_slice(&SENSOR);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One row of pixels, painted with `mode`; returns the resulting colours.
    fn painted(mode: ClipMode, pixels: &[[u8; 3]]) -> Vec<[u8; 3]> {
        let mut img = Rgba8 {
            width: pixels.len(),
            height: 1,
            data: pixels.iter().flat_map(|p| [p[0], p[1], p[2], 255]).collect(),
        };
        paint(
            &mut img,
            &Overlays { display: Some(DisplayClipping { mode, ..Default::default() }), ..Default::default() },
            None,
        );
        img.data.as_chunks::<4>().0.iter().map(|p| [p[0], p[1], p[2]]).collect()
    }

    const WHITE: [u8; 3] = [255; 3];
    const BLACK: [u8; 3] = [0; 3];
    const GREY: [u8; 3] = [128; 3];
    const ORANGE: [u8; 3] = [255, 128, 0];
    const NEAR_WHITE: [u8; 3] = [254; 3];

    #[test]
    fn any_channel() {
        assert_eq!(
            painted(ClipMode::AnyChannel, &[WHITE, BLACK, GREY, ORANGE, NEAR_WHITE]),
            [OVER, UNDER, GREY, OVER, NEAR_WHITE]
        );
    }

    #[test]
    fn luminance_ignores_saturated_colours() {
        assert_eq!(painted(ClipMode::Luminance, &[WHITE, BLACK, GREY, ORANGE]), [OVER, UNDER, GREY, ORANGE]);
    }

    #[test]
    fn saturation_flags_only_colours() {
        assert_eq!(
            painted(ClipMode::Saturation, &[WHITE, BLACK, GREY, ORANGE, [0, 0, 200]]),
            [WHITE, BLACK, GREY, OVER, UNDER]
        );
    }

    #[test]
    fn stripes_alternate() {
        let mut img = Rgba8 { width: 4, height: 1, data: vec![255; 16] };
        let overlays = Overlays { display: Some(DisplayClipping::default()), stripes: 2.0, ..Default::default() };
        paint(&mut img, &overlays, None);
        let greens: Vec<u8> = img.data.as_chunks::<4>().0.iter().map(|p| p[1]).collect();
        assert_eq!(greens, [0, 0, 255, 255]);
    }

    #[test]
    fn sensor_mask() {
        let mut img = Rgba8 { width: 2, height: 1, data: vec![128; 8] };
        let mut mask = Mask::new(2, 1);
        mask.set(1, 0);
        paint(&mut img, &Overlays { sensor: true, ..Default::default() }, Some(&mask));
        assert_eq!(&img.data[..3], [128; 3]);
        assert_eq!(&img.data[4..7], SENSOR);
    }

    #[test]
    fn deserialises_from_js() {
        let o: Overlays = serde_json::from_str(r#"{ "display": { "mode": "saturation" }, "stripes": 6 }"#).unwrap();
        assert_eq!(o.display.unwrap().mode, ClipMode::Saturation);
        assert_eq!(o.display.unwrap().upper, 0.9999);
        assert!(!o.sensor);
    }
}
