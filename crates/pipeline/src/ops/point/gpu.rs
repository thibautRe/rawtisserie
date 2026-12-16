//! The point pass for a GPU shader (roadmap 2.8): the compiled [`PointOps`] described as
//! the steps a shader runs (`apps/web/src/develop/gpu/`), with the tables it reads. The
//! CPU keeps compiling every stage; the shader only mirrors their per-pixel arithmetic,
//! in the same order and with the same fast maths, and must give the same bytes (the
//! web app's `gpu.check.ts`).
//!
//! Covered so far: exposure, colour calibration, colour balance, colour primaries, the
//! tone curve (without preserving detail), filmic (through its 3D table where it covers
//! the pixel, exactly elsewhere, as the CPU does) or the output without it, for any
//! output space; no masks, tone planes or LUTs. Anything else is refused, with why, and
//! renders on the CPU.

use std::hash::{Hash, Hasher};

use super::{Chain, PointOps};
use crate::params::{EditParams, Module, ModuleKind};

/// Why the GPU can't run `p`'s point operations, when that shows in the recipe: checked
/// before compiling them (colour primaries' table is costly), so that a recipe the CPU
/// renders anyway costs nothing more. [`GpuPass::new`] has the last word.
pub fn refusal(p: &EditParams) -> Option<&'static str> {
    for m in p.modules.iter().filter(|m| m.enabled) {
        let point = matches!(
            m.module.kind(),
            ModuleKind::Exposure
                | ModuleKind::ColorCalibration
                | ModuleKind::ColorBalance
                | ModuleKind::ColorPrimaries
                | ModuleKind::ToneCurve
                | ModuleKind::Lut
        );
        if point && m.mask.is_some() {
            return Some("masks");
        }
        match &m.module {
            Module::ToneCurve(tc) if tc.preserve_detail && !tc.is_identity() => return Some("tone planes"),
            Module::Lut(_) => return Some("creative LUTs"),
            _ => {}
        }
    }
    None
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

impl GpuPass {
    /// `ops` described for the shader, or why it can't be.
    pub fn new(ops: PointOps) -> Result<Self, String> {
        if ops.looks.is_some() {
            return Err("creative LUTs".into());
        }
        let Chain::Fixed { affine: (offset, gain), calibration, color_balance, primaries, tone_curve } = &ops.chain
        else {
            return Err("masks or tone planes".into());
        };
        let mut steps = vec![serde_json::json!({ "kind": "affine", "offset": offset, "gain": gain })];
        if let Some(c) = calibration {
            let mut step = c.gpu_json();
            if let Some((shift, min, min_key, table)) = c.gpu_gamut() {
                let key = hash_floats(table.iter().copied());
                step["gamutTable"] = serde_json::json!({
                    "shift": shift, "min": min, "minKey": min_key, "len": table.len(),
                    "table": table_ref("calibration.gamut", key),
                });
            }
            step["kind"] = "calibration".into();
            steps.push(step);
        }
        if let Some(c) = color_balance {
            let mut step = c.gpu_json();
            let (_, _, _, table) = c.gpu_weights();
            let key = hash_floats(table.iter().flatten().copied());
            step["weights"]["table"] = table_ref("colorBalance.weights", key);
            step["weights"]["len"] = table.len().into();
            if c.gpu_gamut().is_some() {
                step["gamut"] = table_ref("colorBalance.gamut", 1);
            }
            step["kind"] = "colorBalance".into();
            steps.push(step);
        }
        if let Some(c) = primaries {
            let mut step = c.gpu_json();
            let id = step["id"].as_str().unwrap_or_default().to_owned();
            step["clut"] = serde_json::json!({ "name": "primaries.clut", "key": id });
            step["delta"] = serde_json::json!({ "name": "primaries.delta", "key": id });
            step["kind"] = "colorPrimaries".into();
            steps.push(step);
        }
        if let Some(c) = tone_curve {
            let mut step = c.gpu_json().ok_or("tone planes")?;
            let key = hash_floats(c.gpu_gains().iter().flatten().copied());
            step["gains"]["table"] = table_ref("toneCurve.gains", key);
            step["kind"] = "toneCurve".into();
            steps.push(step);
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
        let description = serde_json::json!({ "steps": steps, "output": output });
        Ok(Self { ops, description })
    }

    pub fn description(&self) -> &serde_json::Value {
        &self.description
    }

    /// What the CPU renders of `img` with these operations, RGBA8: what the shader must
    /// give for the same pixels (the web app's `gpu.check.ts`, on synthetic ones).
    pub fn render_on_cpu(&self, img: &crate::image::Image) -> Vec<u8> {
        self.ops.render(img).data
    }

    /// A table the description names, as little-endian bytes: `filmic` is RGB u16
    /// (`size³`, red slowest), `filmic.curve` f32, `encode` the 8-bit levels as f32, `colorBalance.weights` RGB f32, `colorBalance.gamut` and
    /// `calibration.gamut` f32, `primaries.clut` and `primaries.delta` RGB f32 (`level³`,
    /// red slowest), `toneCurve.gains` RGB f32.
    pub fn table(&self, name: &str) -> Option<Vec<u8>> {
        let Chain::Fixed { calibration, color_balance, primaries, tone_curve, .. } = &self.ops.chain else {
            return None;
        };
        let rgb = |t: &[[f32; 3]]| t.iter().flatten().flat_map(|v| v.to_le_bytes()).collect();
        let f32s = |t: &[f32]| t.iter().flat_map(|v| v.to_le_bytes()).collect();
        match name {
            "filmic" => {
                let (_, _, _, data) = self.ops.filmic.as_ref()?.lut.as_ref()?.gpu_parts();
                Some(data.iter().flatten().flat_map(|v| v.to_le_bytes()).collect())
            }
            "colorBalance.weights" => {
                let (_, _, _, table) = color_balance.as_ref()?.gpu_weights();
                Some(table.iter().flatten().flat_map(|v| v.to_le_bytes()).collect())
            }
            "filmic.curve" => Some(f32s(self.ops.filmic.as_ref()?.curve.gpu_parts().3)),
            "encode" => Some(self.ops.encode.gpu_parts().3.iter().flat_map(|&v| f32::from(v).to_le_bytes()).collect()),
            "primaries.clut" => Some(rgb(primaries.as_ref()?.gpu_tables().0)),
            "primaries.delta" => Some(rgb(primaries.as_ref()?.gpu_tables().1)),
            "toneCurve.gains" => Some(rgb(&tone_curve.as_ref()?.gpu_gains())),
            "calibration.gamut" => {
                let (_, _, _, table) = calibration.as_ref()?.gpu_gamut()?;
                Some(table.iter().flat_map(|v| v.to_le_bytes()).collect())
            }
            "colorBalance.gamut" => {
                let gamut = color_balance.as_ref()?.gpu_gamut()?;
                Some(gamut.iter().flat_map(|v| v.to_le_bytes()).collect())
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use super::*;
    use crate::ops::point::{FILMIC_LUT_SIZE, FilmicStage};
    use crate::params::{self, EditParams, Filmic};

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
        assert_eq!(pass.table("colorBalance.gamut").unwrap().len(), 361 * 4);
        assert!(pass.table("nothing").is_none());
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
        assert_eq!(pass.table("calibration.gamut").unwrap().len(), len * 4);
        assert!(balance["mixers"].is_array() && balance["logMix"].is_object());
        assert_eq!(balance["grading"]["linear"], true);
        assert_eq!(balance["strength"], 0.5);
    }

    #[test]
    fn what_isnt_covered_is_refused() {
        let mut p = EditParams::default();
        p.add(params::ToneCurve { rgb: [0.1; params::TONE_CURVE_NODES], preserve_detail: true, ..Default::default() });
        assert!(GpuPass::new(ops(&p)).is_err());
        assert_eq!(refusal(&p), Some("tone planes"));
        assert_eq!(refusal(&EditParams::default()), None);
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
