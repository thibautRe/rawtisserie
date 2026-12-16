//! Log mixing (roadmap 4.20): a channel mixer read as film reads it, by ratios rather
//! than by amounts of light. Ours, not a port.
//!
//! A mixer `M` sends grey to its row sums `r`. Read in log, each output channel is the
//! weighted geometric mean of the inputs instead of their weighted sum:
//! `out_i = r_i · c_i · 2^(Σ_j D_ij · log₂ c_j)`, with `D = M / r − I` (each row of `D`
//! adds up to 0). So greys get exactly the linear mix's tint, the identity changes
//! nothing (negative values included), and a channel near zero stays near zero: no
//! colour appears from nothing and nothing goes negative. The result is scaled to the
//! linear mix's luminance, then blended with the linear mix by the amount, 0 … 1.
//!
//! Grey is equal channels here: a mix in a space where it isn't (colour calibration's
//! CAT16) reads `c / g` with `M · diag(g)`, `g` the grey there (the white its adaptation lands on),
//! which mixes the same.
//!
//! A row whose sum isn't positive (it sends grey to black or below) stays linear. A
//! channel is read at least 2⁻¹⁰ of the brightest one, so near-black channels keep the
//! change bounded.

use crate::color::Mat3;
use crate::image::Rgb;
use crate::ops::lut::{exp2_fast, log2_fast};

/// How far below the brightest channel the others are read: 10 stops.
const DEPTH: f32 = 1.0 / 1024.0;
/// The smallest row sum read in log.
const MIN_SUM: f32 = 1e-3;

/// `m` applied to `c`, mixed in log by `amount` (0: the linear mix). `y` gives the
/// luminance in the mix's space, which the log mix keeps.
#[inline(always)]
pub fn mix(m: &Mat3, c: Rgb, amount: f32, y: &[f32; 3]) -> Rgb {
    let lin = [0, 1, 2].map(|i| m[i][0] * c[0] + m[i][1] * c[1] + m[i][2] * c[2]);
    let floor = (c[0].max(c[1]).max(c[2]) * DEPTH).max(1e-20);
    let w = c.map(|v| log2_fast(v.max(floor)));
    let log = [0, 1, 2].map(|i| {
        let r = m[i][0] + m[i][1] + m[i][2];
        let ok = r > MIN_SUM;
        let inv = 1.0 / if ok { r } else { 1.0 };
        // D_ij·w_j, with D = M/r − I: the diagonal's −1 cancels c_i's own w_i.
        let e = (m[i][0] * w[0] + m[i][1] * w[1] + m[i][2] * w[2]) * inv - w[i];
        if ok { r * c[i] * exp2_fast(e) } else { lin[i] }
    });
    let y_of = |v: &Rgb| y[0] * v[0] + y[1] * v[1] + y[2] * v[2];
    let (y_lin, y_log) = (y_of(&lin), y_of(&log));
    let scale = if y_log > 1e-20 { (y_lin / y_log).max(0.0) } else { 1.0 };
    [0, 1, 2].map(|i| lin[i] + amount * (log[i] * scale - lin[i]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::{self, luminance};

    const Y: [f32; 3] = color::LUMA_REC2020;

    fn close(a: Rgb, b: Rgb, tol: f32) -> bool {
        a.iter().zip(&b).all(|(x, y)| (x - y).abs() <= tol * y.abs().max(1e-3))
    }

    #[test]
    fn identity_and_greys_are_as_linear() {
        let tint = [[1.1, 0.0, 0.0], [0.05, 0.95, 0.0], [0.0, -0.1, 0.9]];
        for c in [[0.2f32, 0.2, 0.2], [1.5, 1.5, 1.5]] {
            let lin = mix(&tint, c, 0.0, &Y);
            assert!(close(mix(&tint, c, 1.0, &Y), lin, 1e-4), "{c:?}");
        }
        for c in [[0.3f32, 0.1, 0.02], [-0.01, 0.2, 0.5], [0.0, 0.0, 0.0]] {
            assert!(close(mix(&color::IDENTITY, c, 1.0, &Y), c, 1e-5), "{c:?}");
        }
    }

    #[test]
    fn keeps_the_linear_mix_luminance_and_no_channel_goes_negative() {
        // Red pulled away from green: a linear mix sends saturated greens below zero.
        let m = [[1.4, -0.4, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let c = [0.02f32, 0.5, 0.1];
        let (lin, log) = (mix(&m, c, 0.0, &Y), mix(&m, c, 1.0, &Y));
        assert!(lin[0] < 0.0 && log[0] > 0.0, "{lin:?} {log:?}");
        assert!((luminance(log) - luminance(lin)).abs() < 1e-4 * luminance(lin), "{lin:?} {log:?}");
        // Half way is half way.
        let half = mix(&m, c, 0.5, &Y);
        assert!(close(half, [0, 1, 2].map(|i| (lin[i] + log[i]) / 2.0), 1e-5));
    }

    #[test]
    fn mixes_ratios_and_rows_that_send_grey_below_zero_stay_linear() {
        // Green following red: an orange gains green in both, a blue keeps its tiny green.
        let m = [[1.0, 0.0, 0.0], [0.3, 0.7, 0.0], [0.0, 0.0, 1.0]];
        let orange = mix(&m, [0.6, 0.2, 0.05], 1.0, &Y);
        assert!(orange[1] / orange[0] > 0.2 / 0.6, "{orange:?}");
        let blue = [0.001f32, 0.001, 0.4];
        assert!((mix(&m, blue, 1.0, &Y)[1] - mix(&m, blue, 0.0, &Y)[1]).abs() < 0.01);
        let dark = [[1.0, 0.0, 0.0], [-1.0, 0.5, 0.0], [0.0, 0.0, 1.0]];
        let c = [0.3f32, 0.2, 0.1];
        assert!(mix(&dark, c, 1.0, &Y).iter().all(|v| v.is_finite()));
    }
}
