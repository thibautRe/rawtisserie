//! The colour picker (`Developer::sample`): one pixel of a render, as the render shows it,
//! and what the modules with a graph read there; and picking from an area of the image
//! (`pick_mask_values`, `pick_neutral`). Uses the golden RAWs
//! (`./scripts/fetch-golden-raws.sh`).

use std::path::Path;

use rawtisserie_pipeline::params::{ColorBalance, ColorCalibration, Exposure, Glow, Illuminant, ModuleKind, ToneCurve};
use rawtisserie_pipeline::{Developer, EditParams, Quality, Region, RenderSize};

fn developer() -> Developer {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/raws/sony-ilce-7m3.arw");
    Developer::from_bytes(&std::fs::read(path).expect("golden RAW: run ./scripts/fetch-golden-raws.sh")).unwrap()
}

#[test]
fn a_sample_is_the_rendered_pixel() {
    let mut dev = developer();
    let mut p = EditParams::default_for(dev.metadata());
    p.get_mut::<Exposure>().ev = 0.7;
    p.add(ToneCurve::default());
    p.add(ColorBalance::default());
    let size = RenderSize::fit(600, 600);
    let img = dev.render(&p, size, Quality::Interactive);
    for (x, y) in [(10, 10), (300, 200), (img.width - 1, img.height - 1)] {
        let s = dev.sample(&p, size, x, y, false).expect("cached");
        let at = (y * img.width + x) * 4;
        for c in 0..3 {
            assert!(
                s.display[c].abs_diff(img.data[at + c]) <= 1,
                "{x},{y}: {:?} vs {:?}",
                s.display,
                &img.data[at..at + 3]
            );
        }
        // One read per tone curve and colour balance instance (the default recipe has a
        // colour balance of its own).
        let tone =
            p.modules.iter().find(|m| m.module.kind() == rawtisserie_pipeline::params::ModuleKind::ToneCurve).unwrap();
        assert!(s.reads.iter().any(|r| r.id == tone.id && !r.ev.is_empty()));
        assert!(s.reads.iter().all(|r| r.ev.iter().all(|v| v.is_finite())));
        assert!(s.scene_ev.is_finite());
    }
    // Brighter exposure: brighter scene.
    let before = dev.sample(&p, size, 300, 200, false).unwrap().scene_ev;
    p.get_mut::<Exposure>().ev += 1.0;
    let after = dev.sample(&p, size, 300, 200, false).unwrap().scene_ev;
    assert!((after - before - 1.0).abs() < 0.05, "{before} {after}");
}

#[test]
fn nothing_without_the_spatial_cache_or_outside_the_region() {
    let mut dev = developer();
    let mut p = EditParams::default_for(dev.metadata());
    let size = RenderSize::fit(600, 600);
    assert!(dev.sample(&p, size, 10, 10, false).is_none(), "nothing rendered yet");
    dev.render(&p, size, Quality::Interactive);
    assert!(dev.sample(&p, size, 10, 10, false).is_some());
    // A spatial edit: not rendered yet, so nothing (sampling must not render).
    p.add(Glow::default());
    assert!(dev.sample(&p, size, 10, 10, false).is_none());
    // Unless asked to warm the cache (as a render would).
    assert!(dev.sample(&p, size, 10, 10, true).is_some());
    assert!(dev.sample(&p, size, 10, 10, false).is_some());
    // A region: only its own pixels.
    let region = size.with_region(Region { x: 100, y: 100, width: 50, height: 40 });
    dev.render(&p, region, Quality::Interactive);
    assert!(dev.sample(&p, region, 120, 110, false).is_some());
    assert!(dev.sample(&p, region, 10, 10, false).is_none());
}

fn id_of(p: &EditParams, kind: ModuleKind) -> String {
    p.modules.iter().find(|m| m.module.kind() == kind).unwrap().id.clone()
}

#[test]
fn picked_values_are_what_the_mask_views_measure() {
    let mut dev = developer();
    let mut p = EditParams::default_for(dev.metadata());
    p.add(Glow::default());
    let size = RenderSize::fit(200, 200);
    let img = dev.render(&p, size, Quality::Interactive);
    let all = Region { x: 0, y: 0, width: img.width, height: img.height };
    // A point module (after exposure) and a spatial one (whose input is the spatial output).
    for kind in [ModuleKind::ColorBalance, ModuleKind::Glow] {
        let id = id_of(&p, kind);
        let measures = dev.mask_measures(&p, &id, size).unwrap();
        let picked = dev.pick_mask_values(&p, &id, size, all).unwrap();
        assert_eq!(picked.len(), measures.len(), "{kind:?}");
        for (a, b) in picked.iter().zip(&measures) {
            assert!(a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-4 || x == y), "{kind:?}: {a:?} vs {b:?}");
        }
        // An area: its own pixels.
        let area = Region { x: 50, y: 40, width: 3, height: 2 };
        let picked = dev.pick_mask_values(&p, &id, size, area).unwrap();
        let expected: Vec<_> =
            (40..42).flat_map(|y| (50..53).map(move |x| y * img.width + x)).map(|i| measures[i]).collect();
        assert_eq!(picked.len(), 6);
        for (a, b) in picked.iter().zip(&expected) {
            assert!(a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-4 || x == y), "{kind:?}: {a:?} vs {b:?}");
        }
    }
    // Off the render, or of a kind without a mask: nothing.
    let balance = id_of(&p, ModuleKind::ColorBalance);
    assert!(dev.pick_mask_values(&p, &balance, size, Region { x: 5000, y: 0, width: 4, height: 4 }).is_none());
    assert!(dev.pick_mask_values(&p, &id_of(&p, ModuleKind::Filmic), size, all).is_none());
}

#[test]
fn large_areas_are_read_evenly_skipped() {
    let mut dev = developer();
    let p = EditParams::default_for(dev.metadata());
    let size = RenderSize::fit(1200, 1200);
    let img = dev.render(&p, size, Quality::Interactive);
    let all = Region { x: 0, y: 0, width: img.width, height: img.height };
    let picked = dev.pick_mask_values(&p, &id_of(&p, ModuleKind::ColorBalance), size, all).unwrap();
    assert!(
        picked.len() <= rawtisserie_pipeline::PICK_PIXELS && picked.len() > rawtisserie_pipeline::PICK_PIXELS / 4,
        "{}",
        picked.len()
    );
}

#[test]
fn a_picked_neutral_area_comes_out_grey() {
    let mut dev = developer();
    let mut p = EditParams::default_for(dev.metadata());
    let size = RenderSize::fit(400, 400);
    dev.render(&p, size, Quality::Interactive);
    let calibration = id_of(&p, ModuleKind::ColorCalibration);
    let area = Region { x: 150, y: 100, width: 20, height: 20 };
    let [x, y] = dev.pick_neutral(&p, &calibration, size, area).expect("something to measure");
    let c = p.get_mut::<ColorCalibration>();
    (c.illuminant, c.x, c.y) = (Illuminant::Custom, x, y);
    // What the next module reads there, on average: grey.
    let after = dev.module_input_in(&p, &id_of(&p, ModuleKind::ColorBalance), size, area).unwrap();
    let mean = [0, 1, 2].map(|c| after.iter().map(|px| px[c]).sum::<f32>() / after.len() as f32);
    let g = mean[1];
    assert!(mean.iter().all(|v| (v / g - 1.0).abs() < 0.03), "{mean:?}");
    // Only for colour calibration.
    assert!(dev.pick_neutral(&p, &id_of(&p, ModuleKind::ColorBalance), size, area).is_none());
}

#[test]
fn picked_control_colours_read_their_area_on_the_module_input() {
    use rawtisserie_pipeline::ops::primaries::color_position;
    use rawtisserie_pipeline::params::{ColorPrimaries, ControlColor, Module};
    let mut dev = developer();
    let mut p = EditParams::default_for(dev.metadata());
    let size = RenderSize::fit(600, 600);
    let img = dev.render(&p, size, Quality::Interactive);
    // An area of the frame, as a box of the sensor.
    let area = Region { x: 150, y: 100, width: 20, height: 20 };
    let mapping = dev.sensor_mapping(&p);
    let (w, h) = (img.width as f32, img.height as f32);
    let (l, t) = mapping.to_sensor(area.x as f32 / w, area.y as f32 / h);
    let (r, b) = mapping.to_sensor((area.x + area.width) as f32 / w, (area.y + area.height) as f32 / h);
    let mut primaries = ColorPrimaries::default();
    primaries.colors.push(ControlColor { position: 0.0, area: Some([l, t, r, b]), ..Default::default() });
    p.add(primaries.clone());
    let id = id_of(&p, ModuleKind::ColorPrimaries);
    let read = dev.color_positions(&p, &id, size);
    assert_eq!(read.len(), 7);
    assert!(read[..6].iter().all(Option::is_none), "placed by hand: nothing read");
    let input = dev.module_input_in(&p, &id, size, area).unwrap();
    let mean = [0, 1, 2].map(|c| input.iter().map(|px| px[c]).sum::<f32>() / input.len() as f32);
    let want = color_position(mean, primaries.white_level).unwrap();
    let got = read[6].expect("read");
    assert!((got - want).abs() < 0.5, "{got} vs {want}");
    // It follows what comes before the module: a warmer light moves it.
    let before = got;
    p.get_mut::<ColorCalibration>().temperature -= 1500.0;
    p.get_mut::<ColorCalibration>().illuminant = Illuminant::Daylight;
    let after = dev.color_positions(&p, &id, size)[6].unwrap();
    assert!((after - before).abs() > 0.5, "{before} → {after}");
    // Cropped out: nothing.
    for m in &mut p.modules {
        if let Module::ColorPrimaries(c) = &mut m.module {
            c.colors[6].area = Some([1.5, 1.5, 1.6, 1.6]);
        }
    }
    assert!(dev.color_positions(&p, &id, size)[6].is_none());
}

/// An instance's input is kept between frames (its overlays read it on each one): a
/// developer that measured it before gives what a fresh one does, whatever changed since.
#[test]
fn an_instance_input_kept_follows_what_changes_it() {
    let mut warm = developer();
    let mut p = EditParams::default_for(warm.metadata());
    p.add(ToneCurve { rgb: [0.2; rawtisserie_pipeline::params::TONE_CURVE_NODES], ..Default::default() });
    let size = RenderSize::fit(200, 200);
    let id = id_of(&p, ModuleKind::ColorBalance);
    let fresh = |p: &EditParams| {
        let mut dev = developer();
        dev.render(p, size, Quality::Interactive);
        dev.mask_measures(p, &id, size).unwrap()
    };
    warm.render(&p, size, Quality::Interactive);
    let first = warm.mask_measures(&p, &id, size).unwrap();
    // The instance's own settings: same input.
    p.get_mut::<ColorBalance>().vibrance = 0.5;
    warm.render(&p, size, Quality::Interactive);
    let same = warm.mask_measures(&p, &id, size).unwrap();
    let close = |a: &[[f32; 7]], b: &[[f32; 7]]| {
        a.len() == b.len()
            && a.iter().zip(b).all(|(a, b)| a.iter().zip(b).all(|(x, y)| x == y || (x.is_nan() && y.is_nan())))
    };
    assert!(close(&first, &same));
    assert!(close(&same, &fresh(&p)));
    // A module before it: another input.
    p.get_mut::<Exposure>().ev += 1.0;
    warm.render(&p, size, Quality::Interactive);
    let brighter = warm.mask_measures(&p, &id, size).unwrap();
    assert!(!close(&first, &brighter));
    assert!(close(&brighter, &fresh(&p)));
}

/// A point module before a tone curve preserving detail changes the planes over the
/// spatial image (its statistics), not the image: the GPU takes such drags, uploading the
/// planes alone (`Developer::spatial_ids`, `is_spatial_image_cached`).
#[test]
fn planes_made_again_keep_the_image_and_its_id() {
    let mut dev = developer();
    let mut p = EditParams::default_for(dev.metadata());
    p.add(ToneCurve {
        rgb: [0.1; rawtisserie_pipeline::params::TONE_CURVE_NODES],
        preserve_detail: true,
        ..Default::default()
    });
    let size = RenderSize::fit(600, 600);
    let (id, image_id, _) = dev.spatial_ids(&p, size);
    p.get_mut::<ColorBalance>().saturation = [0.3; 3];
    assert!(!dev.is_spatial_cached(&p, size));
    assert!(dev.is_spatial_image_cached(&p, size));
    let (next, next_image, _) = dev.spatial_ids(&p, size);
    assert_ne!(next, id, "the planes changed");
    assert_eq!(next_image, image_id, "the image didn't");
    assert!(dev.is_spatial_cached(&p, size));
    // A spatial change moves both.
    p.get_mut::<rawtisserie_pipeline::params::Glow>().strength = 0.3;
    assert!(!dev.is_spatial_image_cached(&p, size));
    let (_, moved, _) = dev.spatial_ids(&p, size);
    assert_ne!(moved, image_id);
}
