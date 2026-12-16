//! The colour picker (roadmap 2.7): what one pixel of a render is, as the pointer moves
//! over it. It reads the spatial stages' cached output and runs that pixel through the
//! point modules alone, so it's cheap. Without that cache it gives nothing (a spatial edit
//! is going on: the next render brings the values back), unless asked to `warm` it (the
//! caller is idle, and the view shown lost its cache, e.g. to raw denoise's swap).
//!
//! Picking from the image (a mask's ranges, the light calibration adapts from) reads an
//! area of an instance's input the same way: [`Developer::module_input_in`].

use serde::Serialize;

use super::{Developer, RenderSize};
use crate::Quality;
use crate::color::{self, MIDDLE_GREY, luminance};
use crate::image::{Image, Region, Rgb};
use crate::ops::mask::{MaskPlane, MaskStage};
use crate::ops::primaries;
use crate::ops::tone_curve::{self, Local};
use crate::output::ColorSpace;
use crate::params::{self, EditParams, ModuleKind, ModuleParams};

/// One pixel of a render.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PixelSample {
    /// As the render shows it (8-bit, encoded sRGB, even when the screen shows Display
    /// P3), without the clipping indicators.
    pub display: [u8; 3],
    /// Filmic's input (scene-referred, linear Rec.2020): the image before tone mapping.
    pub scene: Rgb,
    /// Its luminance, EV relative to middle grey.
    pub scene_ev: f32,
    /// What the modules that show data about the image read there.
    pub reads: Vec<ModuleRead>,
}

/// What an instance reads on the pixel, in EV relative to middle grey, as its graph
/// shows it: a tone curve's input (one value, or one per channel), colour balance's input
/// luminance (its ranges' graph).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModuleRead {
    pub id: String,
    pub ev: Vec<f32>,
}

impl Developer {
    /// Pixel `(x, y)` of the render of `params` within `size` (in the whole frame of that
    /// size, not the region's), or `None` outside the region rendered or when the spatial
    /// stages would have to run, unless `warm` (then they do, as for a render).
    pub fn sample(
        &mut self,
        params: &EditParams,
        size: RenderSize,
        x: usize,
        y: usize,
        warm: bool,
    ) -> Option<PixelSample> {
        if !warm && !self.is_spatial_cached(params, size) {
            return None;
        }
        self.sync_source(params);
        let region = self.output_region(params, size);
        if x < region.x || y < region.y || x >= region.right() || y >= region.bottom() {
            return None;
        }
        let as_shot = self.photo.as_shot_illuminant;
        // As interactive renders do (their filmic table is cached).
        let ops = self.point_ops.render_ops(params, as_shot, Quality::Interactive);
        let (_, img, masks) = self.spatial(params, size);
        let i = (y - region.y) * img.width + (x - region.x);
        let pixel = Image { width: 1, height: 1, pixels: vec![img.pixels[i]] };
        let planes: Vec<MaskPlane> =
            masks.iter().map(|m| MaskPlane { id: m.id.clone(), alpha: vec![m.alpha[i]] }).collect();

        // Its values are sRGB's, whatever the screen shows: hex codes, the scopes.
        let srgb = (self.point_ops.display() != ColorSpace::Srgb)
            .then(|| self.point_ops.export_ops(params, as_shot, ColorSpace::Srgb));
        let rendered = srgb.as_ref().unwrap_or(&ops).render_masked(&pixel, &planes);
        let display = [rendered.data[0], rendered.data[1], rendered.data[2]];
        let scene = ops.adjust_image(&pixel, &planes)[0];
        let ev = |v: f32| v.max(1e-12).log2() - MIDDLE_GREY.log2();

        let mut reads = Vec::new();
        for (at, instance) in params.modules.iter().enumerate().filter(|(_, m)| m.enabled) {
            let tone = <params::ToneCurve as ModuleParams>::get(&instance.module);
            let balance = <params::ColorBalance as ModuleParams>::get(&instance.module);
            if tone.is_none() && balance.is_none() {
                continue;
            }
            let before = EditParams {
                version: params.version,
                modules: params.modules[..at].to_vec(),
                shapes: params.shapes.clone(),
                exposure_push: params.exposure_push,
            };
            let input = self.point_ops.input_ops(&before, as_shot).adjust_image(&pixel, &planes)[0];
            let read = match (tone, balance) {
                (Some(p), _) => {
                    // Preserving detail, the curve reads its smoothed mask.
                    let mask = Local::of(p).map(|local| {
                        let [mean, var] = tone_curve::plane_ids(&instance.id);
                        let plane = |id: &str| planes.iter().find(|q| q.id == id).map(|q| q.alpha.as_slice());
                        let stats = plane(&mean).zip(plane(&var)).map(|(m, v)| [m, v]);
                        local.mask(&[input], stats)[0]
                    });
                    tone_curve::read_ev(p, input, mask)
                }
                _ => vec![ev(luminance(input))],
            };
            reads.push(ModuleRead { id: instance.id.clone(), ev: read });
        }
        Some(PixelSample { display, scene, scene_ev: ev(luminance(scene)), reads })
    }
}

/// At most this many pixels of an area are read when picking from it (evenly skipped).
pub const PICK_PIXELS: usize = 1 << 16;

impl Developer {
    /// The input of instance `id` (what the modules before it made) over `area` of a
    /// render of `params` within `size` (pixels in the whole frame of that size, clipped
    /// to the region rendered), at most [`PICK_PIXELS`] of them, evenly skipped. As for
    /// the mask views, a spatial module's input is the spatial stages' output. `None`
    /// without such an instance, or when the area misses the region rendered.
    pub fn module_input_in(
        &mut self,
        params: &EditParams,
        id: &str,
        size: RenderSize,
        area: Region,
    ) -> Option<Vec<Rgb>> {
        self.sync_source(params);
        let at = params.modules.iter().position(|m| m.id == id)?;
        let kind = params.modules[at].module.kind();
        let region = self.output_region(params, size);
        let area = area.intersect(&region)?;
        let step = ((area.width * area.height) as f32 / PICK_PIXELS as f32).sqrt().ceil().max(1.0) as usize;
        let index = |width: usize| -> Vec<usize> {
            (area.y..area.bottom())
                .step_by(step)
                .flat_map(|y| {
                    (area.x..area.right()).step_by(step).map(move |x| (y - region.y) * width + (x - region.x))
                })
                .collect()
        };
        if kind == ModuleKind::MultipleExposure {
            let on_base = self.on_base(params, size)?;
            return Some(index(region.width).iter().map(|&i| on_base.input[i]).collect());
        }
        let as_shot = self.photo.as_shot_illuminant;
        let ops = (kind >= ModuleKind::Exposure).then(|| {
            let before = EditParams {
                version: params.version,
                modules: params.modules[..at].to_vec(),
                shapes: params.shapes.clone(),
                exposure_push: params.exposure_push,
            };
            self.point_ops.input_ops(&before, as_shot)
        });
        let (_, img, masks) = self.spatial(params, size);
        let index = index(img.width);
        let pixels = Image { width: index.len(), height: 1, pixels: index.iter().map(|&i| img.pixels[i]).collect() };
        Some(match ops {
            Some(ops) => {
                let planes: Vec<MaskPlane> = masks
                    .iter()
                    .map(|m| MaskPlane { id: m.id.clone(), alpha: index.iter().map(|&i| m.alpha[i]).collect() })
                    .collect();
                ops.adjust_image(&pixels, &planes)
            }
            None => pixels.pixels,
        })
    }

    /// What a mask's ranges measure on instance `id`'s input over `area` (see
    /// [`module_input_in`](Self::module_input_in)), per pixel: luminance (EV relative to
    /// middle grey), saturation, hue (degrees), red, green and blue (EV), as
    /// [`mask_measures`](Self::mask_measures) gives them. `None` unless the instance is
    /// of a maskable kind and the area is on the render.
    pub fn pick_mask_values(
        &mut self,
        params: &EditParams,
        id: &str,
        size: RenderSize,
        area: Region,
    ) -> Option<Vec<[f32; 6]>> {
        let instance = params.modules.iter().find(|m| m.id == id)?;
        if !instance.module.kind().maskable() {
            return None;
        }
        let input = self.module_input_in(params, id, size, area)?;
        let stage = MaskStage::parametric(&params::Mask::default());
        let ev = |v: f32| (v.max(1e-9) / MIDDLE_GREY).log2();
        Some(
            input
                .iter()
                .map(|c| {
                    let (s, h) = stage.saturation_hue(*c);
                    [ev(luminance(*c)), s, h, ev(c[0]), ev(c[1]), ev(c[2])]
                })
                .collect(),
        )
    }

    /// The light colour calibration instance `id` would adapt from if `area` of its input
    /// is neutral (a grey card, a white wall): the area's mean colour as an xy
    /// chromaticity, as [`detect_illuminant`](Self::detect_illuminant) gives the light it
    /// finds. `None` without such an instance, or with nothing to measure there.
    pub fn pick_neutral(&mut self, params: &EditParams, id: &str, size: RenderSize, area: Region) -> Option<[f32; 2]> {
        let instance = params.modules.iter().find(|m| m.id == id)?;
        if instance.module.kind() != ModuleKind::ColorCalibration {
            return None;
        }
        let input = self.module_input_in(params, id, size, area)?;
        let mut sum = [0.0f64; 3];
        for c in input.iter().filter(|c| c.iter().all(|v| v.is_finite() && *v >= 0.0)) {
            for (s, v) in sum.iter_mut().zip(c) {
                *s += *v as f64;
            }
        }
        let xyz = color::mul_vec(&color::xyz_from_rec2020(), sum.map(|v| v as f32));
        let total = xyz[0] + xyz[1] + xyz[2];
        let xy = [xyz[0] / total, xyz[1] / total];
        (total > 0.0 && xy.iter().all(|v| v.is_finite() && *v > 0.0) && xy[0] + xy[1] < 1.0).then_some(xy)
    }

    /// Where colour primaries instance `id`'s control colours picked from the photo are
    /// now: for each, the position on the hue circle (degrees) of the mean of the
    /// instance's input over its area (normalised sensor coordinates, placed in the frame
    /// of a render of `params` within `size`). `None` for one placed by hand, whose area
    /// shows nothing (cropped out, say) or reads a grey. Its auto-tune: the colours
    /// follow edits made before the module.
    pub fn color_positions(&mut self, params: &EditParams, id: &str, size: RenderSize) -> Vec<Option<f32>> {
        let Some(p) = params
            .modules
            .iter()
            .find(|m| m.id == id)
            .and_then(|m| <params::ColorPrimaries as ModuleParams>::get(&m.module))
            .cloned()
        else {
            return Vec::new();
        };
        let mapping = self.sensor_mapping(params);
        let (width, height, _) = self.output_size(params, size);
        p.colors
            .iter()
            .map(|h| {
                let [l, t, r, b] = h.area?;
                // The area's corners in the frame, and the box holding them.
                let corners = [(l, t), (r, t), (l, b), (r, b)].map(|(u, v)| mapping.from_sensor(u, v));
                let (x0, x1) = corners.iter().fold((f32::MAX, f32::MIN), |(a, z), c| (a.min(c.0), z.max(c.0)));
                let (y0, y1) = corners.iter().fold((f32::MAX, f32::MIN), |(a, z), c| (a.min(c.1), z.max(c.1)));
                if x1 <= 0.0 || y1 <= 0.0 || x0 >= 1.0 || y0 >= 1.0 {
                    return None;
                }
                let px = |v: f32, n: usize| (v.clamp(0.0, 1.0) * n as f32).round() as usize;
                let (x0, x1, y0, y1) = (px(x0, width), px(x1, width), px(y0, height), px(y1, height));
                let area =
                    Region { x: x0, y: y0, width: x1.saturating_sub(x0).max(1), height: y1.saturating_sub(y0).max(1) };
                let input = self.module_input_in(params, id, size, area)?;
                let mut sum = [0.0f64; 3];
                let mut n = 0;
                for c in input.iter().filter(|c| c.iter().all(|v| v.is_finite())) {
                    for (s, v) in sum.iter_mut().zip(c) {
                        *s += f64::from(*v);
                    }
                    n += 1;
                }
                let mean = (n > 0).then(|| sum.map(|v| (v / n as f64) as f32))?;
                primaries::color_position(mean, p.white_level)
            })
            .collect()
    }
}
