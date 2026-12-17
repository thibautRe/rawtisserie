//! The GPU's detail steps (roadmap 2.8, `Developer::next_detail_job` with `gpu`): the
//! contrast equalizer's and glow's jobs, run here as their shaders do
//! (`develop/gpu/equalizer.ts`, `develop/gpu/glow.ts`), must give the developer's own
//! render bit for bit. So their descriptions (`equalizer::gpu`, `GlowOp::gpu`) hold
//! everything, and these functions are the shaders' reference: the same arithmetic, in
//! the same order.
//!
//! Uses the golden RAWs (`./scripts/fetch-golden-raws.sh`).

use std::path::Path;

use rawtisserie_pipeline::image::Rgb;
use rawtisserie_pipeline::ops::diffuse::DiffuseOp;
use rawtisserie_pipeline::ops::equalizer::GpuEqualizer;
use rawtisserie_pipeline::ops::glow::GlowJob;
use rawtisserie_pipeline::params::{ContrastEqualizer, Diffuse, DrawnShape, Glow, GlowShape, Grain, Mask, Shape};
use rawtisserie_pipeline::{DetailJob, Developer, EditParams, Quality, Region, RenderSize};

fn developer() -> Developer {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/raws/sony-ilce-7m3.arw");
    let bytes =
        std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e} (run ./scripts/fetch-golden-raws.sh)", path.display()));
    Developer::from_bytes(&bytes).unwrap()
}

fn fast_exp_neg(x: f32, exp: [f32; 2]) -> f32 {
    f32::from_bits((exp[0] - x * exp[1]).max(0.0) as u32)
}

/// `tap5` over channels `from..to` of five pixels.
fn tap5(
    g: &GpuEqualizer,
    centre: [f32; 4],
    taps: [[f32; 4]; 5],
    channels: std::ops::Range<usize>,
    sharpen: f32,
    out: &mut [f32; 4],
) {
    let (mut sum, mut weight) = ([0.0f32; 4], 0.0f32);
    for (k, v) in taps.iter().enumerate() {
        let mut d2 = 0.0;
        for c in channels.clone() {
            d2 += (v[c] - centre[c]) * (v[c] - centre[c]);
        }
        let w = g.filter[k] * fast_exp_neg(sharpen * d2, g.exp);
        for c in channels.clone() {
            sum[c] += w * v[c];
        }
        weight += w;
    }
    let inv = 1.0 / weight;
    for c in channels {
        out[c] = sum[c] * inv;
    }
}

/// The equalizer's shaders: per band, a row pass, then a column pass that updates the
/// output and the next band's input.
fn run_equalizer(g: &GpuEqualizer, w: usize, h: usize, values: &mut [[f32; 4]]) {
    let mut cur = values.to_vec();
    let mut tmp = vec![[0.0f32; 4]; values.len()];
    let at = |i: isize, n: usize| i.clamp(0, n as isize - 1) as usize;
    for band in &g.bands {
        let m = band.mult as isize;
        let filter = |centre: [f32; 4], taps: [[f32; 4]; 5]| {
            let mut out = [0.0f32; 4];
            tap5(g, centre, taps, 0..1, band.luma[2], &mut out);
            tap5(g, centre, taps, 1..4, band.chroma[2], &mut out);
            out
        };
        for y in 0..h {
            for x in 0..w {
                let taps = std::array::from_fn(|k| cur[y * w + at(x as isize + (k as isize - 2) * m, w)]);
                tmp[y * w + x] = filter(cur[y * w + x], taps);
            }
        }
        for y in 0..h {
            for x in 0..w {
                let taps = std::array::from_fn(|k| tmp[at(y as isize + (k as isize - 2) * m, h) * w + x]);
                let coarse = filter(tmp[y * w + x], taps);
                let (fine, out) = (cur[y * w + x], &mut values[y * w + x]);
                for c in 0..4 {
                    let part = if c == 0 { band.luma } else { band.chroma };
                    if part[3] != 0.0 {
                        let detail = fine[c] - coarse[c];
                        let t = part[1];
                        let soft = (detail - t).max(0.0) + (detail + t).min(0.0);
                        out[c] += part[0] * soft - detail;
                    }
                }
                cur[y * w + x] = coarse;
            }
        }
    }
}

/// Glow's shaders: the halved levels, each octave's box blur (a running sum per row,
/// then per column), and the bilinear sums added to the patch, octave after octave.
fn run_glow(job: &GlowJob) -> Vec<Rgb> {
    let g = &job.gpu;
    let mut levels = vec![(g.width, g.height, job.bright.clone())];
    for _ in 0..g.levels {
        let (w, h, px) = levels.last().unwrap();
        let (hw, hh) = (w / 2, h / 2);
        let mut half = vec![[0.0f32; 3]; hw * hh];
        for y in 0..hh {
            for x in 0..hw {
                let (a, b, c, d) = (
                    px[2 * y * w + 2 * x],
                    px[2 * y * w + 2 * x + 1],
                    px[(2 * y + 1) * w + 2 * x],
                    px[(2 * y + 1) * w + 2 * x + 1],
                );
                half[y * hw + x] = std::array::from_fn(|k| 0.25 * (a[k] + b[k] + c[k] + d[k]));
            }
        }
        levels.push((hw, hh, half));
    }
    let [x0, y0, x1, y1] = g.patch;
    let pw = x1 - x0;
    let mut patch = job.patch.clone();
    for o in &g.octaves {
        let (w, h, ref src) = levels[o.level as usize];
        let mut l = src.clone();
        let mut tmp = l.clone();
        for (&r, &norm) in o.radii.iter().zip(&o.norms) {
            let r = r as isize;
            for y in 0..h {
                let at = |i: isize| y * w + i.clamp(0, w as isize - 1) as usize;
                let mut acc = [0.0f32; 3];
                for i in -r..=r {
                    (0..3).for_each(|c| acc[c] += l[at(i)][c]);
                }
                for x in 0..w as isize {
                    tmp[y * w + x as usize] = acc.map(|a| a * norm);
                    let (add, sub) = (l[at(x + r + 1)], l[at(x - r)]);
                    (0..3).for_each(|c| acc[c] += add[c] - sub[c]);
                }
            }
            for x in 0..w {
                let at = |i: isize| i.clamp(0, h as isize - 1) as usize * w + x;
                let mut acc = [0.0f32; 3];
                for i in -r..=r {
                    (0..3).for_each(|c| acc[c] += tmp[at(i)][c]);
                }
                for y in 0..h as isize {
                    l[y as usize * w + x] = acc.map(|a| a * norm);
                    let (add, sub) = (tmp[at(y + r + 1)], tmp[at(y - r)]);
                    (0..3).for_each(|c| acc[c] += add[c] - sub[c]);
                }
            }
        }
        let d = (1u32 << o.level) as f32;
        let pos = |k: usize, offset: usize, n: usize| {
            let u = (((offset + k) as f32 + 0.5) / d - 0.5).clamp(0.0, (n - 1) as f32);
            let i0 = u as usize;
            (i0, (i0 + 1).min(n - 1), u - i0 as f32)
        };
        let value = |j: usize, i: usize| std::array::from_fn::<f32, 3, _>(|c| l[j * w + i][c] * o.weight[c]);
        for py in 0..y1 - y0 {
            let (j0, j1, t) = pos(py, g.offset[1], h);
            for px in 0..pw {
                let (i0, i1, s) = pos(px, g.offset[0], w);
                let row = |i: usize| {
                    let (p, q) = (value(j0, i), value(j1, i));
                    std::array::from_fn::<f32, 3, _>(|c| p[c] + (q[c] - p[c]) * t)
                };
                let (a, b) = (row(i0), row(i1));
                let out = &mut patch[py * pw + px];
                (0..3).for_each(|c| out[c] += a[c] + (b[c] - a[c]) * s);
            }
        }
    }
    patch
}

/// Render through jobs (`gpu`: the GPU's kinds too), each computed as above.
fn render_with_jobs(dev: &mut Developer, p: &EditParams, size: RenderSize) -> (Vec<u8>, Vec<&'static str>) {
    let mut kinds = Vec::new();
    while let Some(job) = dev.next_detail_job(p, size, true) {
        match job {
            DetailJob::Diffuse(mut job) => {
                kinds.push("diffuse");
                let op = DiffuseOp::new(&job.params, job.scale);
                for plane in &mut job.planes.planes {
                    op.diffuse_plane(plane, job.planes.mask.as_deref(), job.width, job.height);
                }
                dev.provide_diffuse(job.key, job.width, job.height, &job.planes.planes);
            }
            DetailJob::Equalizer(mut job) => {
                kinds.push("equalizer");
                run_equalizer(&job.gpu, job.width, job.height, &mut job.values);
                dev.provide_equalizer(job.key, job.width, job.height, &job.values);
            }
            DetailJob::Glow(job) => {
                kinds.push("glow");
                let values = run_glow(&job.job);
                dev.provide_glow(job.key, job.job.gpu.patch, values);
            }
        }
        assert!(kinds.len() < 10, "jobs never run out");
    }
    (dev.render(p, size, Quality::Final).data, kinds)
}

#[test]
fn gpu_jobs_give_the_developers_render() {
    let mut p = EditParams::default_for(developer().metadata());
    p.add(Diffuse { iterations: 2.0, radius: 8.0, ..Diffuse::default() });
    p.get_mut::<ContrastEqualizer>().luma = [0.7, 0.6, 0.55, 0.5, 0.65, 0.7];
    p.get_mut::<ContrastEqualizer>().chroma = [0.5, 0.55, 0.6, 0.5, 0.5, 0.5];
    p.get_mut::<ContrastEqualizer>().luma_denoise = [0.3, 0.2, 0.0, 0.0, 0.0, 0.1];
    let glow = p.add(Glow { strength: 0.6, threshold: -1.0, radius: 120.0, falloff: 0.3, ..Glow::default() });
    // A second glow, masked to a gradient: blended with the CPU's mask after the job.
    p.shapes.insert("half".into(), Shape::Gradient { anchor: [0.5, 0.5], angle: 30.0, feather: 0.1, opacity: 1.0 });
    let masked =
        p.add(Glow { strength: 0.4, threshold: 0.5, radius: 30.0, hue: 10.0, saturation: 0.6, ..Glow::default() });
    p.modules[masked].mask = Some(Mask {
        drawn: vec![DrawnShape { shape: "half".into(), ..Default::default() }],
        feather: 10.0,
        ..Default::default()
    });

    for (name, size) in [
        ("fit", RenderSize::fit(900, 900)),
        ("region", RenderSize::fit(3000, 3000).with_region(Region { x: 900, y: 500, width: 500, height: 400 })),
    ] {
        let want = developer().render(&p, size, Quality::Final).data;
        let mut dev = developer();
        let (got, kinds) = render_with_jobs(&mut dev, &p, size);
        assert_eq!(kinds, ["diffuse", "equalizer", "glow", "glow"], "{name}");
        assert!(got == want, "{name}: differs from the developer's own render");
        assert!(dev.next_detail_job(&p, size, true).is_none(), "{name}: cached");
    }

    // A source mask: the glow's light comes only from the masked part.
    p.modules[masked].mask.as_mut().unwrap().source = true;
    let size = RenderSize::fit(900, 900);
    let want = developer().render(&p, size, Quality::Final).data;
    let (got, kinds) = render_with_jobs(&mut developer(), &p, size);
    assert_eq!(kinds.len(), 4);
    assert!(got == want, "source mask: differs from the developer's own render");

    // A streak stays on the CPU; a glow with nothing above its threshold needs no job.
    p.modules[glow].module = Glow { shape: GlowShape::Streak, strength: 0.5, ..Glow::default() }.into();
    p.modules[masked].module = Glow { strength: 0.5, threshold: 12.0, ..Glow::default() }.into();
    let want = developer().render(&p, size, Quality::Final).data;
    let (got, kinds) = render_with_jobs(&mut developer(), &p, size);
    assert_eq!(kinds, ["diffuse", "equalizer"]);
    assert!(got == want, "streak: differs from the developer's own render");

    // Without a GPU, only diffuse steps.
    let mut dev = developer();
    assert!(matches!(dev.next_detail_job(&p, size, false), Some(DetailJob::Diffuse(_))));
}

/// A drag of a detail step renders full size when the GPU can take every step left
/// (`is_detail_offloadable`): only once the geometry is cached, and not with a step it
/// doesn't take.
#[test]
fn detail_drags_go_to_the_gpu_when_it_takes_every_step() {
    let mut dev = developer();
    let mut p = EditParams::default_for(dev.metadata());
    p.add(Glow { strength: 0.5, threshold: -1.0, ..Glow::default() });
    p.get_mut::<ContrastEqualizer>().luma = [0.6; 6];
    let size = RenderSize::fit(900, 900);
    assert!(!dev.is_detail_offloadable(&p, size), "nothing cached yet");
    dev.render(&p, size, Quality::Interactive);
    p.get_mut::<Glow>().softness = 0.7;
    assert!(dev.is_detail_offloadable(&p, size));
    assert!(!dev.is_detail_offloadable(&p, RenderSize::fit(800, 800)), "another size isn't cached");
    let mut streak = p.clone();
    streak.get_mut::<Glow>().shape = GlowShape::Streak;
    assert!(!dev.is_detail_offloadable(&streak, size), "a streak stays on the CPU");
    let mut grain = p.clone();
    grain.add(Grain { filling: 0.5, ..Grain::default() });
    assert!(!dev.is_detail_offloadable(&grain, size), "grain stays on the CPU");
}
