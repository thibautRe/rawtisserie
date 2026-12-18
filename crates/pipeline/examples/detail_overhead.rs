//! What a spatial drag costs the CPU around the GPU's detail steps (roadmap 2.8): the
//! pipeline worker's loop (`offloadDetail`, then the GPU's point pass) replayed natively,
//! each job handed back unchanged (the GPU's time left out), timed by phase.
//!
//!   cargo run --release --example detail_overhead -- photo.ARW [zoom]
//!
//! `zoom` is 100 (a 1196×799 region of the full-size frame, as a 100 % view) or `fit`
//! (1196 px). Recipes: a glow, diffuse and the contrast equalizer, then grain over them.

use std::time::Instant;

use rawtisserie_pipeline::params::{ContrastEqualizer, Diffuse, Glow, Grain};
use rawtisserie_pipeline::{DetailJob, Developer, EditParams, Quality, Region, RenderSize};

fn main() {
    let mut args = std::env::args().skip(1);
    let path = args.next().expect("a RAW file");
    let zoom = args.next().unwrap_or_else(|| "100".into());
    let bytes = std::fs::read(&path).unwrap();
    let mut dev = Developer::from_bytes(&bytes).unwrap();
    dev.keep_detail_steps(std::env::var("KEEP").map_or(true, |v| v != "0"));
    let meta = dev.metadata();
    let size = if zoom == "fit" {
        RenderSize::fit(1196, 1196)
    } else {
        // The whole photo's long side, as a 100 % view asks for it.
        RenderSize::fit(6000, 6000).with_region(Region { x: 2400, y: 1600, width: 1196, height: 799 })
    };
    let mut p = EditParams::default_for(meta);
    p.add(Glow { strength: 0.5, threshold: -1.0, ..Glow::default() });
    p.add(Diffuse { iterations: 1.0, radius: 8.0, speed1: -0.2, ..Diffuse::default() });
    p.get_mut::<ContrastEqualizer>().luma = [0.6, 0.6, 0.55, 0.5, 0.55, 0.6];

    for case in ["glow, diffuse, equalizer", "and grain"] {
        if case == "and grain" {
            p.add(Grain { filling: 0.5, ..Grain::default() });
        }
        dev.render(&p, size, Quality::Interactive);
        let mut totals: Vec<(String, f64)> = Vec::new();
        let mut add = |name: String, t: Instant| {
            let ms = t.elapsed().as_secs_f64() * 1e3;
            match totals.iter_mut().find(|(n, _)| *n == name) {
                Some((_, v)) => *v += ms,
                None => totals.push((name, ms)),
            }
        };
        let frames = 5;
        for f in 0..frames {
            p.get_mut::<Glow>().softness = 0.3 + 0.05 * f as f32;
            loop {
                let t = Instant::now();
                let Some(job) = dev.next_detail_job(&p, size, true) else {
                    add("job: none left".into(), t);
                    break;
                };
                let kind = match &job {
                    DetailJob::Diffuse(_) => "diffuse",
                    DetailJob::Equalizer(_) => "equalizer",
                    DetailJob::Glow(_) => "glow",
                    DetailJob::Grain(_) => "grain",
                };
                let (jw, jh) = match &job {
                    DetailJob::Diffuse(j) => (j.width, j.height),
                    DetailJob::Equalizer(j) => (j.width, j.height),
                    DetailJob::Glow(j) => (j.job.gpu.width, j.job.gpu.height),
                    DetailJob::Grain(j) => (j.job.gpu.width, j.job.gpu.height),
                };
                add(format!("job: {kind} ({jw}×{jh})"), t);
                let t = Instant::now();
                match job {
                    DetailJob::Diffuse(j) => dev.provide_diffuse(j.key, j.width, j.height, &j.planes.planes),
                    DetailJob::Equalizer(j) => dev.provide_equalizer(j.key, j.width, j.height, &j.values),
                    DetailJob::Glow(j) => dev.provide_glow(j.key, j.job.gpu.patch, j.job.patch),
                    DetailJob::Grain(j) => dev.provide_grain(j.key, j.job.gpu.width, j.job.gpu.height, j.job.values),
                }
                add(format!("provide: {kind}"), t);
            }
            let t = Instant::now();
            dev.gpu_pass(&p).expect("the GPU covers the point pass");
            add("point ops".into(), t);
            let t = Instant::now();
            let (_, _, img) = dev.spatial_ids(&p, size);
            let (iw, ih) = (img.width, img.height);
            add(format!("spatial image ({iw}×{ih})"), t);
        }
        println!("{zoom}, {case}: ms a frame");
        for (name, ms) in totals {
            println!("  {:>7.1}  {name}", ms / frames as f64);
        }
    }
}
