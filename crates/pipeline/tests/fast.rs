//! Fast copies (roadmap 10.4) of the golden RAWs: a few MB, opened as the original (same
//! size, metadata, lens profile and sensor mapping), rendered close to it at a phone's
//! size, even pushed. Needs `./scripts/fetch-golden-raws.sh`; skipped without the files.
//!
//! ```sh
//! cargo test --release -p rawtisserie-pipeline --test fast -- --nocapture
//! ```

use std::path::Path;
use std::time::Instant;

use rawtisserie_pipeline::params::{Exposure, Module};
use rawtisserie_pipeline::{Developer, EditParams, Quality, RenderSize, decode, fast};

const SIZE: u32 = 1200;

fn mean_difference(a: &[u8], b: &[u8]) -> f64 {
    let (mut sum, mut n) = (0u64, 0u64);
    for (pa, pb) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0) {
        for c in 0..3 {
            sum += pa[c].abs_diff(pb[c]) as u64;
            n += 1;
        }
    }
    sum as f64 / n as f64
}

fn pushed(mut params: EditParams) -> EditParams {
    let mut found = false;
    for m in &mut params.modules {
        if let Module::Exposure(e) = &mut m.module {
            e.ev += 3.0;
            found = true;
        }
        if let Module::Filmic(f) = &mut m.module {
            f.black_exposure -= 3.0;
        }
    }
    if !found {
        params.add(Exposure { ev: 3.0, ..Default::default() });
    }
    params
}

#[test]
fn fast_copies_of_the_golden_raws() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden/raws");
    let Ok(entries) = std::fs::read_dir(&root) else {
        eprintln!("no golden RAWs: skipped (./scripts/fetch-golden-raws.sh)");
        return;
    };
    let mut names: Vec<_> =
        entries.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    let mut tried = 0;
    for name in names {
        let bytes = std::fs::read(root.join(&name)).unwrap();
        let photo = decode::decode(&bytes).unwrap();
        let t = Instant::now();
        let Some(copy) = fast::encode(&photo) else {
            eprintln!("{name}: no fast copy");
            let small = fast::block(photo.width, photo.height) < 2;
            assert!(small || name.ends_with(".raf"), "{name} should have one (only X-Trans and small files have none)");
            continue;
        };
        let made = t.elapsed();
        tried += 1;
        let opened = decode::decode(&copy).unwrap();
        assert!(opened.is_fast());
        assert_eq!((opened.width, opened.height), (photo.width, photo.height), "{name}: the original's size");
        assert_eq!((opened.origin_x, opened.origin_y), (photo.origin_x, photo.origin_y));
        assert_eq!(opened.metadata, photo.metadata, "{name}: metadata");
        assert_eq!(opened.lens, photo.lens, "{name}: lens profile");
        assert_eq!(opened.wb, photo.wb);

        let mut original = Developer::from_bytes(&bytes).unwrap();
        let mut fast = Developer::from_bytes(&copy).unwrap();
        let params = EditParams::default_for(original.metadata());
        assert_eq!(
            original.sensor_mapping(&params).data(),
            fast.sensor_mapping(&params).data(),
            "{name}: crops and masks land where they do on the original"
        );
        let mut diffs = Vec::new();
        for (label, params) in [("default", params.clone()), ("+3 EV", pushed(params))] {
            let a = original.render(&params, RenderSize::fit(SIZE, SIZE), Quality::Final);
            let b = fast.render(&params, RenderSize::fit(SIZE, SIZE), Quality::Final);
            assert_eq!((a.width, a.height), (b.width, b.height), "{name}: same render size");
            let d = mean_difference(&a.data, &b.data);
            diffs.push(format!("{label} {d:.2}"));
            assert!(d < 3.0, "{name} {label}: mean difference {d:.2} levels");
        }
        eprintln!(
            "{name}: {} MB → {:.2} MB, block {}, made in {made:?}; mean difference (8-bit levels): {}",
            bytes.len() / 1_000_000,
            copy.len() as f64 / 1e6,
            fast::block(photo.width, photo.height),
            diffs.join(", ")
        );
    }
    assert!(tried > 0 || !root.exists(), "no golden RAW had a fast copy");
}
