//! Masks' depth and sky parts (roadmap 4.23) read the photo's maps, which the developer
//! is given apart from the recipe (`Developer::set_map`): the planes reading them are
//! keyed by their fingerprints. So a developer that rendered a recipe before the map came (or with
//! another one) must render it afterwards as a fresh developer with the map does; whole
//! and region renders must agree.
//!
//! Uses the golden RAWs (`./scripts/fetch-golden-raws.sh`).

use std::path::Path;

use rawtisserie_pipeline::maps::{MapKind, PhotoMap};
use rawtisserie_pipeline::{Developer, EditParams, Quality, Region, RenderSize};
use serde_json::{Value, json};

const SIZE: u32 = 400;

fn developer() -> Developer {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/raws/sony-ilce-7m3.arw");
    let bytes =
        std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e} (run ./scripts/fetch-golden-raws.sh)", path.display()));
    Developer::from_bytes(&bytes).unwrap()
}

/// The golden raster recipe (shapes, raster parts, masks feathered whole, masked detail
/// steps) with depth ranges: alone, with shapes, with ranges feathered whole, on a
/// spatial step, and with a raster shape reading a mask that has one.
fn recipe() -> EditParams {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/recipes/raster.json");
    let golden: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let mut recipe = golden["recipe"].clone();
    for m in recipe["modules"].as_array_mut().unwrap() {
        let depth = match m["id"].as_str() {
            Some("local") => json!([0.0, 0.0, 0.4, 0.6]),
            Some("sky") => json!([0.5, 0.7, 1.0, 1.0]),
            Some("lift" | "desat") => json!([0.2, 0.3, 0.6, 0.8]),
            _ => continue,
        };
        m["mask"]["depth"] = depth;
    }
    recipe["modules"].as_array_mut().unwrap().push(json!({
        "id": "far", "kind": "exposure", "params": { "ev": -1.5 },
        "mask": { "depth": [0.6, 0.8, 1.0, 1.0], "feather": 12 }
    }));
    recipe["modules"].as_array_mut().unwrap().push(json!({
        "id": "skies", "kind": "colorBalance", "params": { "vibrance": 0.4 },
        "mask": { "enabled": true, "parts": [{ "kind": "sky", "range": [0.3, 0.6, 1.0, 1.0] }], "feather": 8 }
    }));
    EditParams::from_json(&recipe.to_string()).unwrap()
}

/// A map with depth growing to the right and upwards, in `dev`'s sensor frame: `skew`
/// tells two apart.
fn map(dev: &Developer, skew: f32) -> PhotoMap {
    let (w, h) = (48, 32);
    let near: Vec<f32> = (0..h).flat_map(|y| (0..w).map(move |x| (w - x) as f32 + skew * y as f32)).collect();
    dev.map_from_net(MapKind::Depth, &near, w, h).unwrap()
}

/// A sky map, sky at the top (its probability falling down the frame), `lift` moving it.
fn sky(dev: &Developer, lift: f32) -> PhotoMap {
    let (w, h) = (32, 32);
    let p: Vec<f32> = (0..h).flat_map(|y| (0..w).map(move |_| 1.0 - y as f32 / h as f32 + lift)).collect();
    dev.map_from_net(MapKind::Sky, &p, w, h).unwrap()
}

fn render(dev: &mut Developer, params: &EditParams) -> Vec<u8> {
    dev.render(params, RenderSize::fit(SIZE, SIZE), Quality::Final).data
}

#[test]
fn renders_follow_the_map() {
    let params = recipe();
    let mut dev = developer();
    let without = render(&mut dev, &params);

    let first = map(&dev, 1.0);
    dev.set_map(MapKind::Depth, Some(first.clone()));
    let with = render(&mut dev, &params);
    assert_ne!(with, without, "the map changes nothing");
    let mut fresh = developer();
    fresh.set_map(MapKind::Depth, Some(first));
    assert!(with == render(&mut fresh, &params), "a developer that rendered without the map renders stale planes");

    // Another map, then none again.
    let second = map(&dev, -1.0);
    dev.set_map(MapKind::Depth, Some(second.clone()));
    let mut fresh = developer();
    fresh.set_map(MapKind::Depth, Some(second));
    assert!(render(&mut dev, &params) == render(&mut fresh, &params), "another map renders stale planes");
    dev.set_map(MapKind::Depth, None);
    assert!(render(&mut dev, &params) == without, "without the map again, renders stale planes");
}

#[test]
fn renders_follow_the_sky_map() {
    let params = recipe();
    let mut dev = developer();
    dev.set_map(MapKind::Depth, Some(map(&dev, 1.0)));
    let without = render(&mut dev, &params);
    dev.set_map(MapKind::Sky, Some(sky(&dev, 0.0)));
    let with = render(&mut dev, &params);
    assert_ne!(with, without, "the sky map changes nothing");
    let mut fresh = developer();
    fresh.set_map(MapKind::Depth, Some(map(&fresh, 1.0)));
    fresh.set_map(MapKind::Sky, Some(sky(&fresh, 0.0)));
    assert!(with == render(&mut fresh, &params), "a developer that rendered without the sky map renders stale planes");
    dev.set_map(MapKind::Sky, Some(sky(&dev, -0.3)));
    let lower = render(&mut dev, &params);
    assert_ne!(lower, with, "another sky map changes nothing");
    dev.set_map(MapKind::Sky, None);
    assert!(render(&mut dev, &params) == without, "without the sky map again, renders stale planes");
}

#[test]
fn regions_match_the_whole() {
    let params = recipe();
    let mut dev = developer();
    dev.set_map(MapKind::Depth, Some(map(&dev, 1.0)));
    dev.set_map(MapKind::Sky, Some(sky(&dev, 0.0)));
    let whole = dev.render(&params, RenderSize::fit(SIZE, SIZE), Quality::Final);
    let r = Region { x: whole.width / 3, y: whole.height / 4, width: 120, height: 90 };
    let mut fresh = developer();
    fresh.set_map(MapKind::Depth, Some(map(&fresh, 1.0)));
    fresh.set_map(MapKind::Sky, Some(sky(&fresh, 0.0)));
    let part = fresh.render(&params, RenderSize::fit(SIZE, SIZE).with_region(r), Quality::Final);
    assert_eq!((part.width, part.height), (r.width, r.height));
    let row = |y: usize| &whole.data[((r.y + y) * whole.width + r.x) * 4..((r.y + y) * whole.width + r.right()) * 4];
    let crop: Vec<u8> = (0..r.height).flat_map(|y| row(y).to_vec()).collect();
    let off = crop.iter().zip(&part.data).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
    assert!(off <= 1, "a region is {off} levels off the whole render");
}

#[test]
fn views_show_the_depth_and_where_its_range_applies() {
    use rawtisserie_pipeline::ops::clipping::{MaskPart, MaskView, Overlays};
    let params = recipe();
    let mut dev = developer();
    let size = RenderSize::fit(SIZE, SIZE);
    let view = |values| Overlays {
        mask: Some("far".into()),
        mask_view: MaskView { part: MaskPart::Depth, values, index: None },
        ..Overlays::default()
    };
    let plain = dev.render(&params, size, Quality::Final).data;
    // Without a map, nothing to show.
    assert!(dev.render_with_overlays(&params, size, Quality::Final, &view(true)).data == plain);
    dev.set_map(MapKind::Depth, Some(map(&dev, 1.0)));
    let plain = dev.render(&params, size, Quality::Final).data;
    let depth = dev.render_with_overlays(&params, size, Quality::Final, &view(true));
    let applies = dev.render_with_overlays(&params, size, Quality::Final, &view(false));
    assert!(depth.data != plain && applies.data != plain && depth.data != applies.data);
    // The map grows to the right: near (light) on the left, far (dark) on the right.
    let lum = |x: usize| {
        let k = (depth.height / 2 * depth.width + x) * 4;
        depth.data[k..k + 3].iter().map(|v| u32::from(*v)).sum::<u32>()
    };
    assert!(lum(5) > lum(depth.width - 5));
    // A region shows what the whole does there.
    let r = Region { x: 40, y: 30, width: 100, height: 60 };
    let part = dev.render_with_overlays(&params, size.with_region(r), Quality::Final, &view(true));
    let k = |x: usize, y: usize, w: usize| (y * w + x) * 4;
    let off = (0..r.height)
        .flat_map(|y| (0..r.width).map(move |x| (x, y)))
        .map(|(x, y)| {
            let a = &depth.data[k(r.x + x, r.y + y, depth.width)..][..3];
            let b = &part.data[k(x, y, part.width)..][..3];
            a.iter().zip(b).map(|(a, b)| a.abs_diff(*b)).max().unwrap()
        })
        .max()
        .unwrap();
    assert!(off <= 1, "a region's depth view is {off} levels off the whole's");
}
