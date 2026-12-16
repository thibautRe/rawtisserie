//! The point pass for a GPU shader (roadmap 2.8): the compiled [`PointOps`] described as
//! the steps a shader runs (`apps/web/src/develop/gpu/`), with the tables it reads. The
//! CPU keeps compiling every stage; the shader only mirrors their per-pixel arithmetic,
//! in the same order and with the same fast maths, and must give the same bytes (the
//! web app's `gpu.check.ts`).
//!
//! Covered so far: exposure, colour calibration, colour balance, colour primaries, the
//! tone curve (without preserving detail), filmic (through its 3D table where it covers
//! the pixel, exactly elsewhere, as the CPU does) or the output without it, for any
//! output space; masks on any of them (ranges, drawn planes, blend modes), and the tone
//! curve's planes when it preserves detail. Not yet: LUTs. Anything else is refused, with why, and renders on the CPU.

use std::hash::{Hash, Hasher};

use super::{Chain, Masked, PointOps, Step};
use crate::image::Rgb;
use crate::ops::calibration::CalibrationStage;
use crate::ops::color_balance::ColorBalanceStage;
use crate::ops::primaries::ColorPrimariesStage;
use crate::ops::tone_curve::ToneCurveStage;
use crate::params::{EditParams, Module};

/// Why the GPU can't run `p`'s point operations, when that shows in the recipe: checked
/// before compiling them (colour primaries' table is costly), so that a recipe the CPU
/// renders anyway costs nothing more. [`GpuPass::new`] has the last word.
pub fn refusal(p: &EditParams) -> Option<&'static str> {
    p.modules.iter().any(|m| m.enabled && matches!(m.module, Module::Lut(_))).then_some("creative LUTs")
}

/// A render's point operations, ready for the GPU.
pub struct GpuPass {
    ops: PointOps,
    description: serde_json::Value,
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

/// Step `i`'s table `name`, as the description names it.
fn step_table(i: usize, name: &str, key: u64) -> serde_json::Value {
    table_ref(&format!("{i}/{name}"), key)
}

impl GpuPass {
    /// `ops` described for the shader, or why it can't be.
    pub fn new(ops: PointOps) -> Result<Self, String> {
        if ops.looks.is_some() {
            return Err("creative LUTs".into());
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
                let (mut mask, tables) = m.mask.gpu_json();
                // Where its plane is (its drawn part, or the whole mask feathered whole),
                // among the spatial image's: by the instance's id.
                mask["plane"] = if m.mask.drawn { m.id.clone().into() } else { serde_json::Value::Null };
                // Its tables' offsets in `masks`.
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
                json["mask"] = mask;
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
        let masks = (!masks.is_empty()).then(|| table_ref("masks", hash_floats(masks.iter().copied())));
        let description = serde_json::json!({ "steps": steps, "masks": masks, "output": output });
        Ok(Self { ops, description })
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
    /// (`MaskStage::gpu_json`) one after the other.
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
            "masks" => {
                let steps = gpu_steps(&self.ops.chain);
                let tables: Vec<f32> =
                    steps.iter().filter_map(|s| s.masked).flat_map(|m| m.mask.gpu_json().1).collect();
                return (!tables.is_empty()).then(|| f32s(&tables));
            }
            _ => {}
        }
        let (i, name) = name.split_once('/')?;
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
    use crate::params::{self, EditParams, Filmic, ModuleKind};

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
    fn what_isnt_covered_is_refused() {
        let mut p = EditParams::default();
        assert_eq!(refusal(&p), None);
        p.add(params::Lut::default());
        assert_eq!(refusal(&p), Some("creative LUTs"));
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
            luminance: Some([-4.0, -2.0, 1.0, 3.0]),
            hue: Some([300.0, 20.0, 40.0, 90.0]),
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
