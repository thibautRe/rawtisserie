//! A contact sheet of colour balance looks (roadmap 4.20: the film looks), to tune
//! them by eye:
//!
//! ```sh
//! node packages/pipeline/scripts/film-looks.ts > looks.json   # the built-in ones
//! cargo run --release --example film_looks -- looks.json sheet.jpg 480 photo.ARW…
//! ```
//!
//! `looks.json`: `[{ "name": …, "params": { colour balance parameters } }, …]`, the
//! missing ones at their defaults. A row per photo, developed with a new import's recipe:
//! as it is first, then with each look in its colour balance instance, in order (printed).
//! Cells are `size` px squares.

use rawtisserie_pipeline::image::Rgba8;
use rawtisserie_pipeline::params::ColorBalance;
use rawtisserie_pipeline::{Developer, EditParams, Quality, RenderSize, encode};

#[derive(serde::Deserialize)]
struct Look {
    name: String,
    params: ColorBalance,
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 5 {
        eprintln!("usage: film_looks <looks.json> <out.jpg> <size> <photo>…");
        std::process::exit(2);
    }
    let looks: Vec<Look> = serde_json::from_str(&std::fs::read_to_string(&args[1])?)?;
    let size: usize = args[3].parse()?;
    let photos = &args[4..];
    let (columns, gap) = (looks.len() + 1, 8);
    let width = columns * size + (columns + 1) * gap;
    let height = photos.len() * size + (photos.len() + 1) * gap;
    let mut sheet = Rgba8 { width, height, data: [24, 24, 24, 255].repeat(width * height) };
    println!("columns: as imported, {}", looks.iter().map(|l| l.name.as_str()).collect::<Vec<_>>().join(", "));
    for (row, path) in photos.iter().enumerate() {
        let mut dev = Developer::from_bytes(&std::fs::read(path)?)?;
        let base = EditParams::default_for(dev.metadata());
        for column in 0..columns {
            let mut p = base.clone();
            if column > 0 {
                *p.get_mut::<ColorBalance>() = looks[column - 1].params.clone();
            }
            let img = dev.render(&p, RenderSize::fit(size as u32, size as u32), Quality::Final);
            let x0 = gap + column * (size + gap) + (size - img.width) / 2;
            let y0 = gap + row * (size + gap) + (size - img.height) / 2;
            for y in 0..img.height {
                let from = y * img.width * 4;
                let to = ((y0 + y) * width + x0) * 4;
                sheet.data[to..to + img.width * 4].copy_from_slice(&img.data[from..from + img.width * 4]);
            }
        }
        eprintln!("{path}");
    }
    std::fs::write(&args[2], encode::jpeg(&sheet, 88)?)?;
    Ok(())
}
