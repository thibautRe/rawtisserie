//! Takes the tone curve out of LUTs, keeping their colour: the tone-free versions of
//! the built-in LUTs (roadmap 4.20) were made this way.
//!
//! ```sh
//! cargo run --release --example lut_tone_free -- out-dir packages/pipeline/luts/<id>.clut …
//! ```
//!
//! A LUT's tone curve is what it does to greys: `g(Y)`, the luminance a grey of
//! luminance `Y` comes out at, measured along its neutral axis. Each node's output is
//! scaled, in linear light, by `Y_in / g(Y_in)`: greys keep their luminance (their tint
//! stays), and a colour keeps the brightness the LUT gives it relative to grey (darker
//! blues stay darker), so only the curve goes. A colour pushed past white is pulled
//! toward its own grey, which keeps its hue and luminance. Writes each packed, named by
//! its id, and prints the new ids.

use rawtisserie_pipeline::image::Rgb;
use rawtisserie_pipeline::ops::clut::{Clut, Interpolation};

fn decode(v: f32) -> f32 {
    if v <= 0.04045 { v / 12.92 } else { ((v + 0.055) / 1.055).powf(2.4) }
}

fn encode(v: f32) -> f32 {
    if v <= 0.003_130_8 { v * 12.92 } else { 1.055 * v.powf(1.0 / 2.4) - 0.055 }
}

/// Rec. 709 luminance of linear sRGB.
fn luminance(c: Rgb) -> f32 {
    0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

const SAMPLES: usize = 4096;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((out, files)) = args.split_first() else {
        eprintln!("usage: lut_tone_free <out-dir> <file>…");
        std::process::exit(2);
    };
    std::fs::create_dir_all(out)?;
    for path in files {
        let lut = Clut::parse(&std::fs::read(path)?)?;
        // The tone curve, by linear luminance in.
        let curve: Vec<f32> = (0..=SAMPLES)
            .map(|i| {
                let y = i as f32 / SAMPLES as f32;
                let v = encode(y);
                luminance(lut.eval([v; 3], Interpolation::Tetrahedral).map(decode))
            })
            .collect();
        let tone = |y: f32| {
            let x = y.clamp(0.0, 1.0) * SAMPLES as f32;
            let i = (x as usize).min(SAMPLES - 1);
            curve[i] + (x - i as f32) * (curve[i + 1] - curve[i])
        };
        let free = lut.map_nodes(|input, output| {
            let (y_in, lin) = (luminance(input.map(decode)), output.map(decode));
            let g = tone(y_in);
            let k = if g > 1e-6 { (y_in / g).clamp(0.125, 8.0) } else { 1.0 };
            let mut c = lin.map(|v| v * k);
            let (y, max) = (luminance(c), c[0].max(c[1]).max(c[2]));
            if max > 1.0 && y < 1.0 {
                let t = (1.0 - y) / (max - y);
                c = c.map(|v| y + t * (v - y));
            } else if y >= 1.0 {
                c = [1.0; 3];
            }
            c.map(|v| encode(v.max(0.0)))
        });
        std::fs::write(std::path::Path::new(out).join(format!("{}.clut", free.id())), free.to_packed())?;
        println!("{}\t{path}", free.id());
    }
    Ok(())
}
