//! The point pass for a GPU shader (roadmap 2.8): the compiled [`PointOps`] described as
//! the steps a shader runs (`apps/web/src/develop/gpu/`), with the tables it reads. The
//! CPU keeps compiling every stage; the shader only mirrors their per-pixel arithmetic,
//! in the same order and with the same fast maths, and must give the same bytes (the
//! web app's `gpu.check.ts`).
//!
//! Covered so far: exposure, colour calibration, colour balance, colour primaries, the
//! tone curve (without preserving detail), filmic (through its 3D table where it covers
//! the pixel, exactly elsewhere, as the CPU does) or the output without it, for any
//! output space; masks on any of them (ranges, drawn planes, blend modes), the tone
//! curve's planes when it preserves detail, and creative LUTs (masked too, the first
//! ones baked into filmic's table or not) for sRGB and Display P3 output. Anything else
//! is refused, with why, and renders on the CPU.

use std::hash::{Hash, Hasher};

use super::{Chain, Masked, PointOps, Step};
use crate::image::Rgb;
use crate::ops::calibration::CalibrationStage;
use crate::ops::color_balance::ColorBalanceStage;
use crate::ops::primaries::ColorPrimariesStage;
use crate::ops::tone_curve::ToneCurveStage;
use crate::output::ColorSpace;
use crate::params::EditParams;

/// Why the GPU can't run `p`'s point operations, when that shows in the recipe: checked
/// before compiling them (colour primaries' table is costly), so that a recipe the CPU
/// renders anyway costs nothing more. [`GpuPass::new`] has the last word.
pub fn refusal(_p: &EditParams) -> Option<&'static str> {
    // Nothing a recipe has is refused yet: what may be is in `GpuPass::new`.
    None
}

/// A render's point operations, ready for the GPU.
pub struct GpuPass {
    ops: PointOps,
    description: serde_json::Value,
    /// Every mask's tables (the steps', then the LUTs'), one after the other.
    masks: Vec<f32>,
}

/// A table the shader reads, by name: what it is keyed by in the description.
fn table_ref(name: &str, key: u64) -> serde_json::Value {
    serde_json::json!({ "name": name, "key": key.to_string() })
}

fn hash_floats(values: impl Iterator<Item = f32>) -> u64 {
    let mut h = std::hash::DefaultHasher::new();
    values.for_each(|v| v.to_bits().hash(&mut h));
    h.finish()
}

/// One step of the chain, as the shader runs it: a stage, and the mask it's applied
/// through, if any.
struct GpuStep<'a> {
    stage: Stage<'a>,
    masked: Option<&'a Masked>,
}

enum Stage<'a> {
    Affine(&'a Rgb, &'a Rgb),
    Calibration(&'a CalibrationStage),
    ColorBalance(&'a ColorBalanceStage),
    ColorPrimaries(&'a ColorPrimariesStage),
    ToneCurve(&'a ToneCurveStage),
}

impl<'a> Stage<'a> {
    fn of(step: &'a Step) -> Self {
        match step {
            Step::Affine { offset, gain } => Stage::Affine(offset, gain),
            Step::Calibration(s) => Stage::Calibration(s),
            Step::ColorBalance(s) => Stage::ColorBalance(s),
            Step::ColorPrimaries(s) => Stage::ColorPrimaries(s),
            Step::ToneCurve(s) => Stage::ToneCurve(s),
            Step::Masked(_) => unreachable!("a masked step holds an unmasked one"),
        }
    }
}

/// The chain's steps in order: the fixed chain's (its affine step always, as an identity
/// if need be), or each step of a generic one.
fn gpu_steps(chain: &Chain) -> Vec<GpuStep<'_>> {
    match chain {
        Chain::Fixed { affine: (offset, gain), calibration, color_balance, primaries, tone_curve } => {
            let unmasked = |stage| GpuStep { stage, masked: None };
            let mut steps = vec![unmasked(Stage::Affine(offset, gain))];
            steps.extend(calibration.as_deref().map(|s| unmasked(Stage::Calibration(s))));
            steps.extend(color_balance.as_deref().map(|s| unmasked(Stage::ColorBalance(s))));
            steps.extend(primaries.as_deref().map(|s| unmasked(Stage::ColorPrimaries(s))));
            steps.extend(tone_curve.as_deref().map(|s| unmasked(Stage::ToneCurve(s))));
            steps
        }
        Chain::Steps(steps) => steps
            .iter()
            .map(|step| match step {
                Step::Masked(m) => GpuStep { stage: Stage::of(&m.step), masked: Some(m) },
                step => GpuStep { stage: Stage::of(step), masked: None },
            })
            .collect(),
    }
}

fn hash_str(s: &str) -> u64 {
    let mut h = std::hash::DefaultHasher::new();
    s.hash(&mut h);
    h.finish()
}

/// A mask for the shader, its tables appended to `masks` (its offsets shifted there),
/// its plane (its drawn part, or the whole mask feathered whole) found among the
/// spatial image's by the instance's id.
fn mask_json(stage: &crate::ops::mask::MaskStage, id: &str, masks: &mut Vec<f32>) -> serde_json::Value {
    let (mut mask, tables) = stage.gpu_json();
    mask["plane"] = if stage.drawn { id.into() } else { serde_json::Value::Null };
    let base = masks.len() as i64;
    let shift = |v: &mut serde_json::Value| {
        if let Some(at) = v.as_i64().filter(|&at| at >= 0) {
            *v = (at + base).into();
        }
    };
    shift(&mut mask["luminance"]);
    shift(&mut mask["hue"]);
    mask["channels"].as_array_mut().into_iter().flatten().for_each(shift);
    masks.extend(tables);
    mask
}

/// Step `i`'s table `name`, as the description names it.
fn step_table(i: usize, name: &str, key: u64) -> serde_json::Value {
    table_ref(&format!("{i}/{name}"), key)
}

impl GpuPass {
    /// `ops` described for the shader, or why it can't be.
    pub fn new(ops: PointOps) -> Result<Self, String> {
        if ops.looks.is_some() && !matches!(ops.space, ColorSpace::Srgb | ColorSpace::DisplayP3) {
            return Err("creative LUTs for an export's output space".into());
        }
        let mut steps = Vec::new();
        // Every mask's tables, one after the other: one sampler for them all.
        let mut masks = Vec::new();
        for (i, step) in gpu_steps(&ops.chain).iter().enumerate() {
            let mut json = match step.stage {
                Stage::Affine(offset, gain) => serde_json::json!({ "kind": "affine", "offset": offset, "gain": gain }),
                Stage::Calibration(c) => {
                    let mut json = c.gpu_json();
                    if let Some((shift, min, min_key, table)) = c.gpu_gamut() {
                        let key = hash_floats(table.iter().copied());
                        json["gamutTable"] = serde_json::json!({
                            "shift": shift, "min": min, "minKey": min_key, "len": table.len(),
                            "table": step_table(i, "calibration.gamut", key),
                        });
                    }
                    json["kind"] = "calibration".into();
                    json
                }
                Stage::ColorBalance(c) => {
                    let mut json = c.gpu_json();
                    let (_, _, _, table) = c.gpu_weights();
                    let key = hash_floats(table.iter().flatten().copied());
                    json["weights"]["table"] = step_table(i, "colorBalance.weights", key);
                    json["weights"]["len"] = table.len().into();
                    if c.gpu_gamut().is_some() {
                        json["gamut"] = step_table(i, "colorBalance.gamut", 1);
                    }
                    json["kind"] = "colorBalance".into();
                    json
                }
                Stage::ColorPrimaries(c) => {
                    let mut json = c.gpu_json();
                    let id = json["id"].as_str().unwrap_or_default().to_owned();
                    json["tables"] = serde_json::json!({ "name": format!("{i}/primaries"), "key": id });
                    json["kind"] = "colorPrimaries".into();
                    json
                }
                Stage::ToneCurve(c) => {
                    let mut json = c.gpu_json();
                    let key = hash_floats(c.gpu_gains().iter().flatten().copied());
                    json["gains"]["table"] = step_table(i, "toneCurve.gains", key);
                    json["kind"] = "toneCurve".into();
                    json
                }
            };
            if let Some(m) = step.masked {
                json["mask"] = mask_json(&m.mask, &m.id, &mut masks);
                json["blend"] = m.blend.gpu_json();
            }
            steps.push(json);
        }
        let (shift, min, min_key, table) = ops.encode.gpu_parts();
        let key = hash_floats(table.iter().map(|&v| f32::from(v)));
        let encode = serde_json::json!({
            "shift": shift, "min": min, "minKey": min_key, "len": table.len(),
            "table": table_ref("encode", key),
        });
        let output = match &ops.filmic {
            None => serde_json::json!({ "kind": "linear", "toOutput": ops.to_output, "encode": encode }),
            Some(filmic) => {
                let (shift, min, min_key, table) = filmic.curve.gpu_parts();
                let curve = serde_json::json!({
                    "shift": shift, "min": min, "minKey": min_key, "len": table.len(),
                    "table": table_ref("filmic.curve", filmic.id),
                });
                let lut = filmic.lut.as_ref().map(|lut| {
                    let (size, lo, scale, _) = lut.gpu_parts();
                    serde_json::json!({
                        "size": size, "lo": lo, "scale": scale, "lutMax": filmic.lut_max,
                        "table": table_ref("filmic", filmic.id),
                    })
                });
                serde_json::json!({
                    "kind": "filmic",
                    "filmic": filmic.filmic.gpu_json(),
                    "curve": curve,
                    "encode": encode,
                    "lut": lut,
                })
            }
        };
        let mut output = output;
        if let Some(looks) = &ops.looks {
            let (shift, min, min_key, table) = looks.srgb_oetf.gpu_parts();
            let luts: Vec<serde_json::Value> = looks
                .luts
                .iter()
                .enumerate()
                .map(|(i, look)| {
                    let (size, lo, scale, value_scale, _) = look.lut.gpu_parts();
                    let mut json = serde_json::json!({
                        "size": size, "lo": lo, "scale": scale, "valueScale": value_scale,
                        "interpolation": look.interpolation as u32,
                        "strength": look.strength,
                        "table": table_ref(&format!("looks/{i}"), hash_str(look.lut.id())),
                    });
                    if let Some(m) = &look.mask {
                        json["mask"] = mask_json(&m.stage, &m.id, &mut masks);
                        json["blend"] = m.blend.gpu_json();
                    }
                    json
                })
                .collect();
            output["looks"] = serde_json::json!({
                "luts": luts,
                "baked": ops.baked,
                "srgbOutput": ops.space == ColorSpace::Srgb,
                "toSrgb": looks.to_srgb,
                "fromSrgb": looks.from_srgb,
                "oetf": {
                    "shift": shift, "min": min, "minKey": min_key, "len": table.len(),
                    "table": table_ref("looks.oetf", hash_floats(table.iter().copied())),
                },
            });
        }
        let masks_ref = (!masks.is_empty()).then(|| table_ref("masks", hash_floats(masks.iter().copied())));
        let description = serde_json::json!({ "steps": steps, "masks": masks_ref, "output": output });
        Ok(Self { ops, description, masks })
    }

    pub fn description(&self) -> &serde_json::Value {
        &self.description
    }

    /// What the CPU renders of `img` with these operations, RGBA8: what the shader must
    /// give for the same pixels (the web app's `gpu.check.ts`, on synthetic ones). Masks
    /// that read a plane leave the pixels alone, as the shader does without planes.
    pub fn render_on_cpu(&self, img: &crate::image::Image) -> Vec<u8> {
        self.ops.render(img).data
    }

    /// A table the description names, as little-endian bytes: `filmic` is RGB u16
    /// (`size³`, red slowest), `filmic.curve` f32, `encode` the 8-bit levels as f32. Step
    /// `i`'s are `i/…`: `colorBalance.weights` RGB f32, `colorBalance.gamut` and
    /// `calibration.gamut` f32, `primaries` RGB f32 (the full table, then the delta
    /// one, each `level³`, red slowest), `toneCurve.gains` RGB f32; `masks` f32, every mask's tables
    /// (`MaskStage::gpu_json`) one after the other; `looks/i`, the `i`-th creative LUT's
    /// nodes, RGB u16 (`size³`, red fastest), and `looks.oetf` f32.
    pub fn table(&self, name: &str) -> Option<Vec<u8>> {
        let rgb = |t: &[[f32; 3]]| -> Vec<u8> { t.iter().flatten().flat_map(|v| v.to_le_bytes()).collect() };
        let f32s = |t: &[f32]| t.iter().flat_map(|v| v.to_le_bytes()).collect();
        match name {
            "filmic" => {
                let (_, _, _, data) = self.ops.filmic.as_ref()?.lut.as_ref()?.gpu_parts();
                return Some(data.iter().flatten().flat_map(|v| v.to_le_bytes()).collect());
            }
            "filmic.curve" => return Some(f32s(self.ops.filmic.as_ref()?.curve.gpu_parts().3)),
            "encode" => {
                return Some(self.ops.encode.gpu_parts().3.iter().flat_map(|&v| f32::from(v).to_le_bytes()).collect());
            }
            "masks" => return (!self.masks.is_empty()).then(|| f32s(&self.masks)),
            "looks.oetf" => return Some(f32s(self.ops.looks.as_ref()?.srgb_oetf.gpu_parts().3)),
            _ => {}
        }
        let (i, name) = name.split_once('/')?;
        if i == "looks" {
            let look = self.ops.looks.as_ref()?.luts.get(name.parse::<usize>().ok()?)?;
            return Some(look.lut.gpu_parts().4.iter().flatten().flat_map(|v| v.to_le_bytes()).collect());
        }
        let steps = gpu_steps(&self.ops.chain);
        let step = steps.get(i.parse::<usize>().ok()?)?;
        match (name, &step.stage) {
            ("colorBalance.weights", Stage::ColorBalance(c)) => Some(rgb(c.gpu_weights().3)),
            ("colorBalance.gamut", Stage::ColorBalance(c)) => Some(f32s(&c.gpu_gamut()?[..])),
            ("calibration.gamut", Stage::Calibration(c)) => Some(f32s(c.gpu_gamut()?.3)),
            ("primaries", Stage::ColorPrimaries(c)) => {
                let (clut, delta) = c.gpu_tables();
                Some([rgb(clut), rgb(delta)].concat())
            }
            ("toneCurve.gains", Stage::ToneCurve(c)) => Some(rgb(&c.gpu_gains())),
            _ => None,
        }
    }
}

/// An overlay over a render, for the GPU: the point operations before the instance it
/// shows (its input, from the spatial image), and what it paints there
/// (`Developer::gpu_overlay`). The shader paints it over the frame it has just drawn,
/// before reading it back.
pub struct GpuOverlay {
    input: GpuPass,
    overlay: serde_json::Value,
    /// The hue view's colours, RGB rows (`overlay.hues`).
    hues: Vec<[f32; 3]>,
    /// The mask's tables, when it paints one (`overlay.mask`).
    mask: Vec<f32>,
}

impl GpuOverlay {
    /// `input`: the operations giving the instance's input; `overlay`: what it paints.
    pub(crate) fn new(
        input: PointOps,
        overlay: serde_json::Value,
        hues: Vec<[f32; 3]>,
        mask: Vec<f32>,
    ) -> Result<Self, String> {
        let mut overlay = overlay;
        let (tint, opacity) = crate::ops::clipping::MASK_TINT;
        overlay["tint"] = serde_json::json!(tint);
        overlay["opacity"] = opacity.into();
        Ok(Self { input: GpuPass::new(input)?, overlay, hues, mask })
    }

    /// The input's steps (as [`GpuPass::description`], its output unused) and the overlay.
    pub fn description(&self) -> serde_json::Value {
        let mut d = self.input.description().clone();
        d["overlay"] = self.overlay.clone();
        if !self.hues.is_empty() {
            d["overlay"]["hues"] = table_ref("overlay.hues", hash_floats(self.hues.iter().flatten().copied()));
        }
        if !self.mask.is_empty() {
            d["overlay"]["tables"] = table_ref("overlay.mask", hash_floats(self.mask.iter().copied()));
        }
        d
    }

    /// The instance's input from `img` (reading `planes`), as the shader computes it.
    pub fn input_on_cpu(&self, img: &crate::image::Image, planes: &[crate::ops::mask::MaskPlane]) -> Vec<Rgb> {
        self.input.ops.adjust_image(img, planes)
    }

    /// A table the description names: the input's, `overlay.hues` (RGB f32, 360 rows) or
    /// `overlay.mask` (f32, `MaskStage::gpu_json`'s).
    pub fn table(&self, name: &str) -> Option<Vec<u8>> {
        match name {
            "overlay.hues" => Some(self.hues.iter().flatten().flat_map(|v| v.to_le_bytes()).collect()),
            "overlay.mask" => Some(self.mask.iter().flat_map(|v| v.to_le_bytes()).collect()),
            _ => self.input.table(name),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use super::*;
    use crate::ops::point::{FILMIC_LUT_SIZE, FilmicStage};
    use crate::params::{self, EditParams, Filmic, Module, ModuleKind};

    /// Interactive point operations, filmic through its table, as a developer renders
    /// once filmic's settings stay.
    fn ops(p: &EditParams) -> PointOps {
        let filmic = p.get::<Filmic>().map(|f| Rc::new(FilmicStage::new(f, Some(FILMIC_LUT_SIZE))));
        PointOps::with_filmic(p, Some([0.36, 0.37]), filmic)
    }

    #[test]
    fn the_default_recipe_runs_on_the_gpu() {
        let pass = GpuPass::new(ops(&EditParams::default())).expect("covered");
        let kinds: Vec<_> = pass.description()["steps"].as_array().unwrap().iter().map(|s| s["kind"].clone()).collect();
        assert_eq!(kinds, ["affine", "calibration", "colorBalance"]);
        assert_eq!(pass.table("filmic").unwrap().len(), FILMIC_LUT_SIZE.pow(3) * 6);
        assert_eq!(pass.table("2/colorBalance.gamut").unwrap().len(), 361 * 4);
        assert!(pass.table("nothing").is_none());
        assert!(pass.table("1/colorBalance.gamut").is_none() && pass.table("9/mask").is_none());
    }

    #[test]
    fn calibration_and_colour_balance_run_on_the_gpu_whatever_their_settings() {
        let mut p = EditParams::default();
        for m in &mut p.modules {
            match &mut m.module {
                Module::ColorCalibration(c) => {
                    (c.red, c.log_mix, c.gamut, c.grey) = ([1.3, -0.3, 0.0], 1.0, 3.0, [0.3, 0.6, 0.1]);
                }
                Module::ColorBalance(b) => {
                    (b.hue_shift, b.strength) = (30.0, 0.5);
                    (b.midtones.red, b.midtones.log_mix) = ([1.2, -0.2, 0.0], 1.0);
                }
                _ => {}
            }
        }
        let pass = GpuPass::new(ops(&p)).expect("covered");
        let steps = &pass.description()["steps"];
        let (calibration, balance) = (&steps[1], &steps[2]);
        assert!(calibration["logMix"].is_object() && calibration["grey"].is_array());
        assert_eq!(calibration["compression"], 2);
        let len = calibration["gamutTable"]["len"].as_u64().unwrap() as usize;
        assert_eq!(pass.table("1/calibration.gamut").unwrap().len(), len * 4);
        assert!(balance["mixers"].is_array() && balance["logMix"].is_object());
        assert_eq!(balance["grading"]["linear"], true);
        assert_eq!(balance["strength"], 0.5);
    }

    #[test]
    fn creative_luts_run_on_the_gpu_with_their_masks() {
        use crate::ops::clut::{Clut, ClutStore};
        let cube = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n0.9 0.95 1\n";
        let lut = Clut::from_cube(cube).unwrap();
        let mut p = EditParams::default();
        let lut_ref = || params::LutRef { id: lut.id().into(), name: "test".into(), path: None };
        p.add(params::Lut { lut: Some(lut_ref()), ..Default::default() });
        let at = p.add(params::Lut { lut: Some(lut_ref()), strength: 0.5, ..Default::default() });
        p.modules[at].mask = Some(params::Mask::of(vec![params::MaskPart::range(params::PartKind::Luminance {
            range: [-6.0, -4.0, 0.0, 2.0],
        })]));
        assert_eq!(refusal(&p), None);
        let mut store = ClutStore::default();
        store.insert(lut.clone());
        let built = |space| {
            let filmic = p.get::<Filmic>().map(|f| Rc::new(FilmicStage::for_space(f, None, space)));
            let ops = PointOps::with_stages(
                &p,
                None,
                filmic,
                &mut |cp| Rc::new(crate::ops::primaries::ColorPrimariesStage::build(cp)),
                &store,
            );
            GpuPass::new(ops.for_space(space))
        };
        let pass = built(ColorSpace::Srgb).expect("covered");
        let looks = &pass.description()["output"]["looks"];
        assert_eq!(looks["luts"].as_array().unwrap().len(), 2);
        assert!(looks["luts"][0]["mask"].is_null());
        assert_eq!(looks["luts"][1]["strength"], 0.5);
        assert!(looks["luts"][1]["mask"]["luminance"].as_i64().unwrap() >= 0);
        assert_eq!(pass.table("looks/1").unwrap().len(), 8 * 3 * 2);
        assert!(pass.table("masks").is_some() && pass.table("looks.oetf").is_some());
        assert!(built(ColorSpace::DisplayP3).is_ok());
        assert!(built(ColorSpace::AdobeRgb).is_err());
    }

    #[test]
    fn a_tone_curve_preserving_detail_reads_its_planes() {
        let mut p = EditParams::default();
        let at = p.add(params::ToneCurve {
            rgb: [0.1; params::TONE_CURVE_NODES],
            preserve_detail: true,
            ..Default::default()
        });
        assert_eq!(refusal(&p), None);
        let pass = GpuPass::new(ops(&p)).expect("covered");
        let steps = pass.description()["steps"].as_array().unwrap().clone();
        let curve = steps.iter().find(|s| s["kind"] == "toneCurve").unwrap();
        let ids = crate::ops::tone_curve::plane_ids(&p.modules[at].id);
        assert_eq!(curve["planes"], serde_json::json!(ids));
        assert_eq!(curve["mode"], 2);
    }

    #[test]
    fn masked_steps_run_on_the_gpu_each_with_its_mask() {
        let mut p = EditParams::default();
        let at = p.add(params::Exposure { ev: 1.0, ..Default::default() });
        p.modules[at].mask = Some(params::Mask {
            enabled: true,
            parts: vec![
                params::MaskPart::range(params::PartKind::Luminance { range: [-4.0, -2.0, 1.0, 3.0] }),
                params::MaskPart::range(params::PartKind::Hue { range: [300.0, 20.0, 40.0, 90.0] }),
            ],
            blend: params::BlendMode::SoftLight,
            invert: true,
            ..Default::default()
        });
        assert_eq!(refusal(&p), None);
        let pass = GpuPass::new(ops(&p)).expect("covered");
        let steps = pass.description()["steps"].as_array().unwrap().clone();
        let masked: Vec<_> = steps.iter().enumerate().filter(|(_, s)| s["mask"].is_object()).collect();
        assert_eq!(masked.len(), 1);
        let (i, step) = masked[0];
        assert_eq!(step["kind"], "affine");
        let mask = &step["mask"];
        assert_eq!((mask["luminance"].as_i64(), mask["channels"][0].as_i64()), (Some(0), Some(-1)));
        assert!(mask["plane"].is_null() && mask["invert"] == true);
        assert_eq!(step["blend"]["mode"], params::BlendMode::SoftLight as u32);
        let len = mask["bits"]["len"].as_u64().unwrap() as usize;
        assert_eq!(mask["hue"].as_u64(), Some(len as u64));
        assert_eq!(pass.table("masks").unwrap().len(), (len + 4097) * 4);
        assert!(pass.table(&format!("{i}/mask")).is_none());
    }

    #[test]
    fn filmic_runs_exactly_without_its_table_and_without_filmic_the_output_is_linear() {
        let exact = GpuPass::new(PointOps::with_filmic_lut(&EditParams::default(), None, None)).expect("covered");
        let output = &exact.description()["output"];
        assert_eq!(output["kind"], "filmic");
        assert!(output["lut"].is_null());
        assert!(exact.table("filmic.curve").is_some() && exact.table("encode").is_some());
        let mut p = EditParams::default();
        p.modules.retain(|m| m.module.kind() != ModuleKind::Filmic);
        assert_eq!(GpuPass::new(ops(&p)).expect("covered").description()["output"]["kind"], "linear");
    }
}
