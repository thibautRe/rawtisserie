//! Masks' depth ranges (roadmap 4.23) read the photo's depth map, which the developer is
//! given apart from the recipe (`Developer::set_depth`): the planes reading it are keyed
//! by its fingerprint. So a developer that rendered a recipe before the map came (or with
//! another one) must render it afterwards as a fresh developer with the map does; whole
//! and region renders must agree.
//!
//! Uses the golden RAWs (`./scripts/fetch-golden-raws.sh`).

use std::path::Path;

use rawtisserie_pipeline::depth::DepthMap;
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
    EditParams::from_json(&recipe.to_string()).unwrap()
}

/// A map with depth growing to the right and upwards, in `dev`'s sensor frame: `skew`
/// tells two apart.
fn map(dev: &Developer, skew: f32) -> DepthMap {
    let (w, h) = (48, 32);
    let near: Vec<f32> = (0..h).flat_map(|y| (0..w).map(move |x| (w - x) as f32 + skew * y as f32)).collect();
    dev.depth_from_nearness(&near, w, h).unwrap()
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
    dev.set_depth(Some(first.clone()));
    let with = render(&mut dev, &params);
    assert_ne!(with, without, "the map changes nothing");
    let mut fresh = developer();
    fresh.set_depth(Some(first));
    assert!(with == render(&mut fresh, &params), "a developer that rendered without the map renders stale planes");

    // Another map, then none again.
    let second = map(&dev, -1.0);
    dev.set_depth(Some(second.clone()));
    let mut fresh = developer();
    fresh.set_depth(Some(second));
    assert!(render(&mut dev, &params) == render(&mut fresh, &params), "another map renders stale planes");
    dev.set_depth(None);
    assert!(render(&mut dev, &params) == without, "without the map again, renders stale planes");
}

#[test]
fn regions_match_the_whole() {
    let params = recipe();
    let mut dev = developer();
    dev.set_depth(Some(map(&dev, 1.0)));
    let whole = dev.render(&params, RenderSize::fit(SIZE, SIZE), Quality::Final);
    let r = Region { x: whole.width / 3, y: whole.height / 4, width: 120, height: 90 };
    let mut fresh = developer();
    fresh.set_depth(Some(map(&fresh, 1.0)));
    let part = fresh.render(&params, RenderSize::fit(SIZE, SIZE).with_region(r), Quality::Final);
    assert_eq!((part.width, part.height), (r.width, r.height));
    let row = |y: usize| &whole.data[((r.y + y) * whole.width + r.x) * 4..((r.y + y) * whole.width + r.right()) * 4];
    let crop: Vec<u8> = (0..r.height).flat_map(|y| row(y).to_vec()).collect();
    let off = crop.iter().zip(&part.data).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
    assert!(off <= 1, "a region is {off} levels off the whole render");
}
