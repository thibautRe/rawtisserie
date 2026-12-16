//! Spike (roadmap 2.8): the point pass's parameters for a GPU shader, for the
//! settings the spike's shader supports (the default recipe's chain: exposure, colour
//! calibration, colour balance's saturation and brilliance, filmic through its 3D
//! table, sRGB). Not used by the app.

use super::{Chain, PointOps};
use crate::output::ColorSpace;

/// The description (JSON) and filmic's 3D table (RGB, 16 bits, `size³`), or what the
/// spike doesn't support.
pub fn describe(ops: &PointOps) -> Result<(serde_json::Value, Vec<u16>), String> {
    if ops.space != ColorSpace::Srgb {
        return Err("output space other than sRGB".into());
    }
    if ops.looks.is_some() {
        return Err("creative LUTs".into());
    }
    let Chain::Fixed { affine: (offset, gain), calibration, color_balance, primaries, tone_curve } = &ops.chain else {
        return Err("masked steps or tone planes".into());
    };
    if primaries.is_some() || tone_curve.is_some() {
        return Err("colour primaries or tone curve".into());
    }
    let filmic = ops.filmic.as_ref().ok_or("no filmic")?;
    let lut = filmic.lut.as_ref().ok_or("filmic without its 3D table")?;
    let (size, lo, scale, data) = lut.gpu_parts();
    let json = serde_json::json!({
        "affine": { "offset": offset, "gain": gain },
        "calibration": calibration.as_ref().map(|c| c.gpu_json()).transpose()?,
        "colorBalance": color_balance.as_ref().map(|c| c.gpu_json()).transpose()?,
        "filmic": {
            "luma": filmic.filmic.gpu_luma(),
            "lut": { "size": size, "lo": lo, "scale": scale },
            "lutMax": filmic.lut_max,
        },
    });
    Ok((json, data.iter().flatten().copied().collect()))
}
