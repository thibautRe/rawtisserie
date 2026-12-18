//! Export a RAW file with export options, as the app does:
//!
//! ```sh
//! cargo run --release --example export -- photo.ARW out.tif '{"format":"tiff","colorSpace":"displayP3"}' [params.json]
//! ```
//!
//! The options are `ExportOptions` JSON; the metadata is the file's. Without
//! `params.json`, the image gets the recipe of a new import. A recipe with raw denoise is
//! denoised first, on every core, with the models in `DENOISE_MODELS_DIR` (default
//! `models/denoise`).

use std::time::Instant;

use rawtisserie_pipeline::export::{self, ExportMetadata, ExportOptions};
use rawtisserie_pipeline::nn::Model;
use rawtisserie_pipeline::pipeline::DenoiseStatus;
use rawtisserie_pipeline::{Developer, EditParams, denoise};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("usage: export <input> <output> <options.json> [params.json]");
        std::process::exit(2);
    }
    let options: ExportOptions = serde_json::from_str(&args[3])?;
    let mut dev = Developer::from_bytes(&std::fs::read(&args[1])?)?;
    let params = match args.get(4) {
        Some(path) => EditParams::from_json(&std::fs::read_to_string(path)?)?,
        None => EditParams::default_for(dev.metadata()),
    };
    denoise_all(&mut dev, &params)?;
    let metadata = ExportMetadata { photo: dev.metadata().clone(), ..Default::default() };
    let t = Instant::now();
    let file = export::render(&mut dev, &params, &options, &metadata)?;
    eprintln!("exported {} bytes in {:?}", file.len(), t.elapsed());
    std::fs::write(&args[2], file)?;
    Ok(())
}

/// The recipe's raw denoise, every tile at once on every core.
fn denoise_all(dev: &mut Developer, params: &EditParams) -> Result<(), Box<dyn std::error::Error>> {
    let DenoiseStatus::NeedsModel(id) = dev.denoise_status(params) else { return Ok(()) };
    let dir = std::env::var("DENOISE_MODELS_DIR").unwrap_or_else(|_| "models/denoise".into());
    let bytes = std::fs::read(format!("{dir}/{id}.anselnn"))?;
    let model = Model::from_bytes(&bytes)?;
    dev.load_denoise_model(&id, &bytes)?;
    let mut jobs = Vec::new();
    while let Some(job) = dev.next_denoise_tile(params, None) {
        jobs.push(job);
    }
    let t = Instant::now();
    let count = jobs.len();
    let todo = std::sync::Mutex::new(jobs);
    let done = std::sync::Mutex::new(Vec::new());
    std::thread::scope(|s| {
        for _ in 0..std::thread::available_parallelism().map_or(4, |n| n.get()) {
            s.spawn(|| {
                while let Some(job) = todo.lock().unwrap().pop() {
                    let (key, core) = (job.key, job.input.core);
                    let values = denoise::run_tile(&model, job.input);
                    done.lock().unwrap().push((key, core, values));
                }
            });
        }
    });
    for (key, core, values) in done.into_inner()? {
        dev.provide_denoise_tile(key, core, values);
    }
    eprintln!("denoised {count} tiles in {:?}", t.elapsed());
    Ok(())
}
