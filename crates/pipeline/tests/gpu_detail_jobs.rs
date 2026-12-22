//! The GPU's detail steps (roadmap 2.8, `Developer::next_detail_job` with `gpu`): the
//! contrast equalizer's, glow's and film grain's jobs, run here as their shaders do
//! (`develop/gpu/equalizer.ts`, `develop/gpu/glow.ts`, `develop/gpu/grain.ts`), must give the developer's own
//! render bit for bit. So their descriptions (`equalizer::gpu`, `GlowOp::gpu`, `GrainOp::gpu`) hold
//! everything, and these functions are the shaders' reference: the same arithmetic, in
//! the same order.
//!
//! Uses the golden RAWs (`./scripts/fetch-golden-raws.sh`).

use std::path::Path;

use rawtisserie_pipeline::image::Rgb;
use rawtisserie_pipeline::ops::diffuse::DiffuseOp;
use rawtisserie_pipeline::ops::equalizer::GpuEqualizer;
use rawtisserie_pipeline::ops::glow::GlowJob;
use rawtisserie_pipeline::ops::grain::{GrainJob, NO_CELL};
use rawtisserie_pipeline::params::{
    ColorBalance, ColorCalibration, ContrastEqualizer, Diffuse, Exposure, Glow, GlowShape, Grain, GrainMode,
    GrainRelativeTo, Mask, MaskOp, MaskPart, PartKind, Shape,
};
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

thread_local! {
    /// The grain jobs' blurs: their kernel's length, or 1000 for box passes.
    static BLURS: std::cell::RefCell<Vec<usize>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The grain shaders: the blur (an exact kernel along rows then columns, or box passes'
/// running sums), then per pixel and plane the tile sampled under each cell reaching it,
/// cross-faded ([`GpuGrain`]'s tables), times the blurred pixel.
fn run_grain(job: &GrainJob) -> Vec<Rgb> {
    let g = &job.gpu;
    BLURS.with(|b| b.borrow_mut().push(if g.radii.is_empty() { g.kernel.len() } else { 1000 }));
    let (w, h) = (g.width, g.height);
    let mut img = job.values.clone();
    let mut tmp = vec![[0.0f32; 3]; w * h];
    let clamp = |i: isize, n: usize| i.clamp(0, n as isize - 1) as usize;
    if !g.kernel.is_empty() {
        let r = (g.kernel.len() / 2) as isize;
        for y in 0..h {
            for x in 0..w {
                let mut acc = [0.0f32; 3];
                for (k, kv) in g.kernel.iter().enumerate() {
                    let p = img[y * w + clamp(x as isize + k as isize - r, w)];
                    (0..3).for_each(|c| acc[c] += p[c] * kv);
                }
                tmp[y * w + x] = acc;
            }
        }
        for y in 0..h {
            for x in 0..w {
                let mut acc = [0.0f32; 3];
                for (k, kv) in g.kernel.iter().enumerate() {
                    let p = tmp[clamp(y as isize + k as isize - r, h) * w + x];
                    (0..3).for_each(|c| acc[c] += p[c] * kv);
                }
                img[y * w + x] = acc;
            }
        }
    }
    for (&radius, &norm) in g.radii.iter().zip(&g.norms) {
        let r = radius as isize;
        for y in 0..h {
            let mut acc = [0.0f32; 3];
            for i in -r..=r {
                let p = img[y * w + clamp(i, w)];
                (0..3).for_each(|c| acc[c] += p[c]);
            }
            for x in 0..w as isize {
                tmp[y * w + x as usize] = acc.map(|a| a * norm);
                let (add, sub) = (img[y * w + clamp(x + r + 1, w)], img[y * w + clamp(x - r, w)]);
                (0..3).for_each(|c| acc[c] += add[c] - sub[c]);
            }
        }
        for x in 0..w {
            let mut acc = [0.0f32; 3];
            for i in -r..=r {
                let p = tmp[clamp(i, h) * w + x];
                (0..3).for_each(|c| acc[c] += p[c]);
            }
            for y in 0..h as isize {
                img[y as usize * w + x] = acc.map(|a| a * norm);
                let (add, sub) = (tmp[clamp(y + r + 1, h) * w + x], tmp[clamp(y - r, h) * w + x]);
                (0..3).for_each(|c| acc[c] += add[c] - sub[c]);
            }
        }
    }
    let n = g.tile;
    let mask = n - 1;
    let taps = g.taps;
    for y in 0..h {
        for x in 0..w {
            let mut grain = [1.0f32; 3];
            for (plane, out) in grain.iter_mut().enumerate().take(g.planes) {
                let tile = &job.tiles[plane * n * n..][..n * n];
                let (mut sum, mut squares) = (0.0f32, 0.0f32);
                for jy in 0..2 {
                    let cy = g.cell_y[2 * y + jy];
                    if cy == NO_CELL {
                        continue;
                    }
                    for jx in 0..2 {
                        let cx = g.cell_x[2 * x + jx];
                        if cx == NO_CELL {
                            continue;
                        }
                        let at = 2 * (cy as usize * g.cells_x + cx as usize);
                        let (ox, oy) = (g.offsets[at] as usize, g.offsets[at + 1] as usize);
                        let mut v = 0.0f32;
                        for ky in 0..taps {
                            let weight = g.wy[y * taps + ky];
                            if weight == 0.0 {
                                continue;
                            }
                            let row = ((g.ys[y] as usize + oy + ky) & mask) * n;
                            let mut reduced = 0.0f32;
                            for kx in 0..taps {
                                reduced += g.wx[x * taps + kx] * tile[row + ((g.xs[x] as usize + ox + kx) & mask)];
                            }
                            v += weight * reduced;
                        }
                        let weight = g.cell_wx[2 * x + jx] * g.cell_wy[2 * y + jy];
                        sum += weight * (v - 1.0);
                        squares += weight * weight;
                    }
                }
                *out = (1.0 + sum / squares.max(1e-12).sqrt()).max(0.0);
            }
            let p = &mut img[y * w + x];
            if g.planes == 1 {
                *p = p.map(|c| c * grain[0]);
            } else {
                let k = g.colorfulness;
                let d = [grain[0] - 1.0, grain[1] - 1.0, grain[2] - 1.0];
                let mean = (d[0] + d[1] + d[2]) / 3.0;
                for c in 0..3 {
                    p[c] *= (1.0 + mean + (d[c] - mean) * k).max(0.0);
                }
            }
        }
    }
    img
}

/// Render through jobs (`gpu`: the GPU's kinds too), each computed as above.
fn render_with_jobs(dev: &mut Developer, p: &EditParams, size: RenderSize) -> (Vec<u8>, Vec<&'static str>) {
    let kinds = run_detail_jobs(dev, p, size);
    (dev.render(p, size, Quality::Final).data, kinds)
}

/// Runs a render's detail jobs as the GPU would: their kinds.
fn run_detail_jobs(dev: &mut Developer, p: &EditParams, size: RenderSize) -> Vec<&'static str> {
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
            DetailJob::Grain(job) => {
                kinds.push("grain");
                let values = run_grain(&job.job);
                dev.provide_grain(job.key, job.job.gpu.width, job.job.gpu.height, values);
            }
        }
        assert!(kinds.len() < 10, "jobs never run out");
    }
    kinds
}

/// A render with its detail jobs, then its mask jobs, measured as the GPU must
/// (`MaskJob::measure_on_cpu`): the render, and how many masks were measured.
fn render_with_mask_jobs(dev: &mut Developer, p: &EditParams, size: RenderSize) -> (Vec<u8>, usize) {
    run_detail_jobs(dev, p, size);
    let mut n = 0;
    while let Some(job) = dev.next_mask_job(p, size) {
        let img = dev.mask_job_image();
        assert_eq!((img.width, img.height), (job.width, job.height));
        let measured = job.measure_on_cpu(img);
        dev.provide_mask(job.key, measured);
        n += 1;
        assert!(n < 10, "mask jobs never run out");
    }
    (dev.render(p, size, Quality::Final).data, n)
}

/// Masks feathered whole measured by the GPU (`next_mask_job`) give the developer's own
/// render: one after earlier point modules, one with a drawn part, a second whose input
/// reads the first's, under detail steps (a padded region) and without, zoomed in too.
/// Only what changes is measured again: a drag of a module before them, not of theirs.
#[test]
fn mask_jobs_give_the_developers_render() {
    let mut p = EditParams::default_for(developer().metadata());
    p.get_mut::<ColorCalibration>().green = [0.0, 0.95, 0.05];
    p.get_mut::<ColorBalance>().saturation = [0.6, 0.35, 0.35];
    p.shapes.insert("half".into(), Shape::Gradient { anchor: [0.5, 0.5], angle: 30.0, feather: 0.1, opacity: 1.0 });
    let first = p.add(ColorBalance { brilliance: [-0.5, 0.0, 0.0], ..ColorBalance::default() });
    p.modules[first].mask = Some(Mask {
        parts: vec![MaskPart::range(PartKind::Blue { range: [-2.0, -1.0, 3.0, 4.0] })],
        feather: 60.0,
        edge_aware: true,
        ..Default::default()
    });
    let second = p.add(ColorBalance { vibrance: 0.4, ..ColorBalance::default() });
    p.modules[second].mask = Some(Mask {
        parts: vec![
            MaskPart::shape("half", MaskOp::Union),
            MaskPart::range(PartKind::Luminance { range: [-4.0, -2.0, 1.0, 3.0] }),
        ],
        feather: 20.0,
        edge_aware: false,
        invert: true,
        ..Default::default()
    });
    // `add` keeps pipeline order: find it by id.
    let id = p.modules[second].id.clone();
    let mut glowing = p.clone();
    glowing.add(Glow { strength: 0.4, threshold: 0.5, radius: 30.0, ..Glow::default() });
    for (name, p, size) in [
        ("fit", &p, RenderSize::fit(900, 900)),
        ("region", &p, RenderSize::fit(3000, 3000).with_region(Region { x: 900, y: 500, width: 500, height: 400 })),
        (
            "glow, region",
            &glowing,
            RenderSize::fit(3000, 3000).with_region(Region { x: 900, y: 500, width: 500, height: 400 }),
        ),
    ] {
        let mut dev = developer();
        let (got, n) = render_with_mask_jobs(&mut dev, p, size);
        assert_eq!(n, 2, "{name}");
        assert!(got == developer().render(p, size, Quality::Final).data, "{name}: differs from the developer's own");
        assert!(dev.next_mask_job(p, size).is_none(), "{name}: cached");
        let mut p = p.clone();
        p.get_mut::<Exposure>().ev += 0.3;
        let (got, n) = render_with_mask_jobs(&mut dev, &p, size);
        assert_eq!(n, 2, "{name}: a module before both");
        assert!(got == developer().render(&p, size, Quality::Final).data, "{name}: after a drag");
        let mut p = p.clone();
        let at = p.modules.iter().position(|m| m.id == id).expect("the second mask's instance");
        p.modules[at].module = ColorBalance { vibrance: 0.6, ..ColorBalance::default() }.into();
        let (got, n) = render_with_mask_jobs(&mut dev, &p, size);
        assert_eq!(n, 0, "{name}: the masked module itself");
        assert!(got == developer().render(&p, size, Quality::Final).data, "{name}: after its own drag");
    }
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
    p.modules[masked].mask =
        Some(Mask { parts: vec![MaskPart::shape("half", MaskOp::Union)], feather: 10.0, ..Default::default() });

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

/// Film grain's jobs, run as `develop/gpu/grain.ts` does, give the developer's render: mono
/// and colour, small grain (the exact blur) and large (box passes), relative to the photo
/// (reduced renders sample a reduction of the tile) and to the output, fit and a region.
#[test]
fn grain_jobs_give_the_developers_render() {
    let base = EditParams::default_for(developer().metadata());
    let cases = [
        ("mono", Grain { filling: 0.5, ..Grain::default() }),
        ("colour", Grain { mode: GrainMode::Color, filling: 0.4, size: 2.0, ..Grain::default() }),
        ("large", Grain { filling: 0.6, size: 24.0, ..Grain::default() }),
        ("output", Grain { filling: 0.6, size: 3.0, relative_to: GrainRelativeTo::Output, ..Grain::default() }),
    ];
    for (case, grain) in cases {
        let mut p = base.clone();
        p.add(grain);
        p.get_mut::<ContrastEqualizer>().luma = [0.6; 6];
        for (name, size) in [
            ("fit", RenderSize::fit(900, 900)),
            ("region", RenderSize::fit(6000, 6000).with_region(Region { x: 2100, y: 1300, width: 700, height: 500 })),
        ] {
            let want = developer().render(&p, size, Quality::Final).data;
            let mut dev = developer();
            let (got, kinds) = render_with_jobs(&mut dev, &p, size);
            assert_eq!(kinds, ["equalizer", "grain"], "{case} {name}");
            assert!(got == want, "{case} {name}: differs from the developer's own render");
            assert!(dev.next_detail_job(&p, size, true).is_none(), "{case} {name}: cached");
        }
    }
    let blurs = BLURS.with(|b| b.borrow().clone());
    assert!(blurs.contains(&1000), "box passes: {blurs:?}");
    assert!(blurs.iter().any(|&k| k > 1 && k < 1000), "an exact kernel: {blurs:?}");
}

/// A developer keeping its steps' outputs (`keep_detail_steps`, the interactive one's)
/// computes only the steps from the one changed: dragging the last step's slider gives
/// its job alone, and the same render as a fresh developer's, on the GPU and off it.
#[test]
fn kept_steps_leave_only_the_changed_ones() {
    let mut p = EditParams::default_for(developer().metadata());
    p.add(Diffuse { iterations: 1.0, radius: 8.0, ..Diffuse::default() });
    p.get_mut::<ContrastEqualizer>().luma = [0.7, 0.6, 0.55, 0.5, 0.65, 0.7];
    p.add(Glow { strength: 0.6, threshold: -1.0, radius: 60.0, ..Glow::default() });
    let size = RenderSize::fit(3000, 3000).with_region(Region { x: 900, y: 500, width: 500, height: 400 });
    let mut dev = developer();
    dev.keep_detail_steps(true);
    let (_, kinds) = render_with_jobs(&mut dev, &p, size);
    assert_eq!(kinds, ["diffuse", "equalizer", "glow"]);
    for softness in [0.4, 0.6] {
        p.get_mut::<Glow>().softness = softness;
        let (got, kinds) = render_with_jobs(&mut dev, &p, size);
        assert_eq!(kinds, ["glow"], "the steps before it are kept");
        assert!(got == developer().render(&p, size, Quality::Final).data, "differs from a fresh render");
    }
    // An earlier step changed: it and those after it.
    p.get_mut::<ContrastEqualizer>().mix = 0.8;
    let (got, kinds) = render_with_jobs(&mut dev, &p, size);
    assert_eq!(kinds, ["equalizer", "glow"]);
    assert!(got == developer().render(&p, size, Quality::Final).data, "differs from a fresh render");
    // On the CPU alone (a draft), the same.
    let draft = RenderSize::fit(900, 900);
    dev.render(&p, draft, Quality::Interactive);
    p.get_mut::<Glow>().softness = 0.5;
    let got = dev.render(&p, draft, Quality::Interactive).data;
    assert!(got == developer().render(&p, draft, Quality::Interactive).data, "CPU: differs from a fresh render");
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
    dev.render(&grain, size, Quality::Interactive);
    grain.get_mut::<Glow>().softness = 0.5;
    assert!(dev.is_detail_offloadable(&grain, size), "grain goes to the GPU too");
    grain.get_mut::<Grain>().filling = 0.6;
    assert!(dev.is_detail_offloadable(&grain, size), "a grain drag too");
    let region = RenderSize::fit(6000, 6000).with_region(Region { x: 2100, y: 1300, width: 1200, height: 800 });
    dev.render(&grain, region, Quality::Interactive);
    grain.get_mut::<Grain>().filling = 0.7;
    assert!(dev.is_detail_offloadable(&grain, region), "a grain drag zoomed in");
}
