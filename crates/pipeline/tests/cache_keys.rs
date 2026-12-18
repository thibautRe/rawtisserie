//! The developer caches the spatial stages by what they depend on (`GeometryKey`,
//! `MasksKey`, `PointMasksKey`, `DetailKey`, `step_key`) and the point operations by
//! theirs (`PointOpsCache`). A parameter missing from its key leaves an edit without
//! effect, or the worker pool rendering a stale spatial image.
//!
//! So: for every number and switch of every golden recipe (the module parameters, masks
//! and shapes, defaults included), a developer that has just rendered the recipe renders
//! the recipe with that one value changed exactly as a developer with nothing cached does
//! (or, when the frame's size changed, one with only the same base cached).
//! New parameters are covered without being listed here.
//!
//! Uses the golden RAWs (`./scripts/fetch-golden-raws.sh`).

use std::path::Path;

use rawtisserie_pipeline::{Developer, EditParams, Quality, RenderSize};
use serde_json::Value;

const SIZE: u32 = 240;

fn golden(path: &str) -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden").join(path)
}

fn read(path: &std::path::Path) -> Vec<u8> {
    std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e} (run ./scripts/fetch-golden-raws.sh)", path.display()))
}

/// The golden RAW of each sha256 in `raws.txt`.
fn golden_raw_by_sha(sha: &str) -> Vec<u8> {
    let listed = std::fs::read_to_string(golden("raws.txt")).unwrap();
    let name = listed
        .lines()
        .filter(|l| !l.trim().is_empty() && !l.starts_with('#'))
        .find_map(|l| {
            let mut f = l.split_whitespace();
            (f.next() == Some(sha)).then(|| f.next().unwrap().to_string())
        })
        .unwrap_or_else(|| panic!("{sha} isn't a golden RAW"));
    read(&golden("raws").join(name))
}

/// JSON pointers to every number and boolean under `value`.
fn leaves(value: &Value, at: String, out: &mut Vec<String>) {
    match value {
        Value::Number(_) | Value::Bool(_) => out.push(at),
        Value::Array(items) => {
            for (i, v) in items.iter().enumerate() {
                leaves(v, format!("{at}/{i}"), out);
            }
        }
        Value::Object(fields) => {
            for (k, v) in fields {
                leaves(v, format!("{at}/{}", k.replace('~', "~0").replace('/', "~1")), out);
            }
        }
        Value::String(_) | Value::Null => {}
    }
}

/// For a pointer into a module instance: its kind and the pointer within it.
fn module_param(recipe: &Value, pointer: &str) -> Option<(String, String)> {
    let rest = pointer.strip_prefix("/modules/")?;
    let (index, param) = rest.split_once('/')?;
    let kind = recipe["modules"][index.parse::<usize>().ok()?]["kind"].as_str()?;
    Some((kind.to_string(), format!("/{param}")))
}

/// `value` changed enough to matter: a switch flipped, a number moved.
fn changed(value: &Value) -> Value {
    match value {
        Value::Bool(b) => Value::Bool(!b),
        Value::Number(n) if n.is_u64() || n.is_i64() => Value::from(n.as_i64().unwrap_or(0) + 1),
        Value::Number(n) => {
            let x = n.as_f64().unwrap();
            Value::from(x + (0.2 * x.abs()).max(0.05))
        }
        _ => unreachable!(),
    }
}

/// What changing one value of a recipe showed.
enum Outcome {
    /// Same render warm and cold; whether it differs from the recipe's.
    Same {
        moved: bool,
    },
    Stale(&'static str),
    /// Rendering it panicked (a value out of what the UI gives, or a bug: see the message).
    Panicked,
}

/// Renders `recipe`, then `edited`, on a developer that keeps its caches, and `edited` on
/// a fresh one.
fn check(base: &Developer, recipe: &EditParams, edited: &EditParams, unedited: &[u8]) -> Outcome {
    let size = RenderSize::fit(SIZE, SIZE);
    let run = || {
        let mut warm = base.sibling();
        // As the interactive developer does: an edit of a later step starts from earlier ones'.
        warm.keep_detail_steps(true);
        warm.render(recipe, size, Quality::Final);
        let spatial = warm.spatial_image(edited, size).pixels.clone();
        let image = warm.render(edited, size, Quality::Final);
        let mut cold = base.sibling();
        let mut fresh = cold.render(edited, size, Quality::Final);
        if cold.spatial_image(edited, size).pixels != spatial {
            // A cached base is kept for sizes within its binning factor's reach, so
            // when the frame changes, the warm render may rightly come from a finer
            // base: compare with one rendered from that base.
            cold = base.sibling();
            cold.render(recipe, size, Quality::Final);
            cold.release_all_but_base();
            fresh = cold.render(edited, size, Quality::Final);
        }
        if cold.spatial_image(edited, size).pixels != spatial {
            Outcome::Stale("the spatial image is stale")
        } else if fresh.data != image.data {
            Outcome::Stale("the render is stale")
        } else {
            Outcome::Same { moved: fresh.data != unedited }
        }
    };
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)).unwrap_or(Outcome::Panicked)
}

/// Every edit of one value of a golden recipe: (recipe, pointer, recipe, edited).
fn edits() -> Vec<(String, String, EditParams, EditParams)> {
    let mut recipes: Vec<_> = std::fs::read_dir(golden("recipes")).unwrap().map(|e| e.unwrap().path()).collect();
    recipes.sort();
    let mut out = Vec::new();
    // A module's value already changed from the same value in another recipe isn't
    // changed again: the recipes share their defaults. Shapes and masks always are.
    let mut seen = std::collections::HashSet::new();
    for path in recipes {
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let case: Value = serde_json::from_slice(&read(&path)).unwrap();
        let recipe = EditParams::from_json(&case["recipe"].to_string()).unwrap();
        // Everything the recipe holds, defaults included.
        let full = serde_json::to_value(&recipe).unwrap();
        let mut pointers = Vec::new();
        leaves(&full, String::new(), &mut pointers);
        for pointer in pointers.into_iter().filter(|p| p != "/version") {
            if let Some((module, param)) = module_param(&full, &pointer)
                && !param.starts_with("/mask")
                && !seen.insert((module, param, full.pointer(&pointer).unwrap().to_string()))
            {
                continue;
            }
            let mut edited = full.clone();
            *edited.pointer_mut(&pointer).unwrap() = changed(full.pointer(&pointer).unwrap());
            // A value the recipe can't hold (a count out of its range…) isn't an edit.
            if let Ok(edited) = serde_json::from_value::<EditParams>(edited) {
                out.push((name.clone(), pointer, recipe.clone(), edited));
            }
        }
    }
    out
}

#[test]
fn every_parameter_is_in_its_cache_key() {
    let raw = read(&golden("raws/sony-ilce-7m3.arw"));
    let edits = edits();
    assert!(edits.len() > 200, "only {} edits: is the recipe walk broken?", edits.len());
    let threads = std::thread::available_parallelism().map_or(1, |n| n.get()).min(6);
    let next = std::sync::atomic::AtomicUsize::new(0);
    let outcomes: Vec<(usize, Outcome)> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let base = Developer::from_bytes(&raw).unwrap();
                    let mut unedited: Option<(String, Vec<u8>)> = None;
                    let mut done = Vec::new();
                    loop {
                        let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some((name, _, recipe, edited)) = edits.get(i) else { break };
                        for sha in recipe.exposure_photos() {
                            if !base.exposures().contains(sha) {
                                let photo = rawtisserie_pipeline::decode::decode(&golden_raw_by_sha(sha)).unwrap();
                                base.exposures_mut().insert(sha, photo);
                            }
                        }
                        if unedited.as_ref().is_none_or(|(n, _)| n != name) {
                            let size = RenderSize::fit(SIZE, SIZE);
                            unedited = Some((name.clone(), base.sibling().render(recipe, size, Quality::Final).data));
                        }
                        done.push((i, check(&base, recipe, edited, &unedited.as_ref().unwrap().1)));
                    }
                    done
                })
            })
            .collect();
        workers.into_iter().flat_map(|w| w.join().unwrap()).collect()
    });

    let (mut moved, mut stale, mut panicked) = (0, Vec::new(), Vec::new());
    for (i, outcome) in outcomes {
        let (name, pointer, ..) = &edits[i];
        match outcome {
            Outcome::Same { moved: true } => moved += 1,
            Outcome::Same { moved: false } => {}
            Outcome::Stale(what) => stale.push(format!("{name} {pointer}: {what}")),
            Outcome::Panicked => panicked.push(format!("{name} {pointer}")),
        }
    }
    stale.sort();
    panicked.sort();
    println!("{} values changed, {moved} of them changing the render", edits.len());
    assert!(panicked.is_empty(), "rendering panicked with:\n  {}", panicked.join("\n  "));
    assert!(stale.is_empty(), "values missing from a cache key:\n  {}", stale.join("\n  "));
}
