//! Film grain on a photo, timed, for looking at the grain and its cost:
//!
//! ```sh
//! cargo run --release --example grain -- photo.ARW out-dir ['{"filling":0.85,"mode":"color"}']
//! cargo run --release --example grain -- - out-dir ['{…}'] flat
//! ```
//!
//! Writes the photo with the grain (the default recipe plus a grain instance with these
//! parameters) at fit sizes and a 1:1 crop of its centre, and the times of a render
//! with and without the grain and of the grain's simulation. With `flat`, the grain on a
//! flat grey field at a few scales instead (look for repeats there), with its deviation.

use std::time::Instant;

use rawtisserie_pipeline::image::Region;
use rawtisserie_pipeline::ops::grain::GrainOp;
use rawtisserie_pipeline::params::Grain;
use rawtisserie_pipeline::{Developer, EditParams, Quality, RenderSize, encode, image::Image};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let out = &args[2];
    std::fs::create_dir_all(out)?;
    let grain: Grain = serde_json::from_str(args.get(3).map_or("{}", |s| s.as_str()))?;

    if args.get(4).is_some_and(|a| a == "flat") {
        for scale in [1.0, 0.5, 0.27, 0.12] {
            flat(&grain, scale, 1600, 1000, &format!("{out}/flat-{scale}.jpg"));
        }
        return Ok(());
    }
    // The simulation alone, on a pixel.
    let t = Instant::now();
    GrainOp::new(&grain, 1.0).apply(&mut Image::new(1, 1), (0, 0));
    eprintln!("simulation: {:?}", t.elapsed());

    let mut dev = Developer::from_bytes(&std::fs::read(&args[1])?)?;
    let plain = EditParams::default_for(dev.metadata());
    let mut params = plain.clone();
    params.add(grain);
    for (size, name) in [(1600, "fit-1600"), (3000, "fit-3000")] {
        let s = RenderSize::fit(size, size);
        dev.render(&plain, s, Quality::Final);
        let t = Instant::now();
        dev.render(&plain, s, Quality::Final);
        let without = t.elapsed();
        let mut timed = Instant::now();
        let img = dev.render(&params, s, Quality::Final);
        let with = timed.elapsed();
        // Once more: the spatial image again (as when another spatial stage changes).
        dev.release_cache();
        dev.render(&plain, s, Quality::Final);
        timed = Instant::now();
        dev.render(&params, s, Quality::Final);
        eprintln!("{name}: {:?} without, {with:?} with, {:?} again", without, timed.elapsed());
        std::fs::write(format!("{out}/{name}.jpg"), encode::jpeg(&img, 92)?)?;
    }
    let (w, h, _) = dev.output_size(&params, RenderSize::FULL);
    let region = Region { x: w / 2 - 800, y: h / 2 - 600, width: 1600, height: 1200 };
    let t = Instant::now();
    let img = dev.render(&params, RenderSize::FULL.with_region(region), Quality::Final);
    eprintln!("1:1 region {}×{}: {:?}", region.width, region.height, t.elapsed());
    std::fs::write(format!("{out}/crop.jpg"), encode::jpeg(&img, 92)?)?;
    let t = Instant::now();
    dev.render(&params, RenderSize::FULL, Quality::Final);
    eprintln!("full size {w}×{h}: {:?}", t.elapsed());
    Ok(())
}

/// A flat grey field with the grain, at `scale`, as an sRGB JPEG, and its relative deviation.
fn flat(grain: &Grain, scale: f32, w: usize, h: usize, path: &str) {
    let mut img = Image::new(w, h);
    img.pixels.fill([0.18; 3]);
    GrainOp::new(grain, scale).apply(&mut img, (0, 0));
    let n = img.pixels.len() as f64;
    let mean = img.pixels.iter().map(|p| p[1] as f64).sum::<f64>() / n;
    let sd = (img.pixels.iter().map(|p| (p[1] as f64 - mean).powi(2)).sum::<f64>() / n).sqrt();
    eprintln!("{path}: relative deviation {:.3}", sd / mean);
    let rgba = rawtisserie_pipeline::image::Rgba8 {
        width: w,
        height: h,
        data: img
            .pixels
            .iter()
            .flat_map(|p| {
                let e = |v: f32| (255.0 * v.clamp(0.0, 1.0).powf(1.0 / 2.2) + 0.5) as u8;
                [e(p[0]), e(p[1]), e(p[2]), 255]
            })
            .collect(),
    };
    std::fs::write(path, encode::jpeg(&rgba, 95).unwrap()).unwrap();
}
