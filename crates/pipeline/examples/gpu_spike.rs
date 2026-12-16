//! GPU spike (roadmap 2.8): dumps what a shader of the point pass needs, for a photo
//! with its default recipe, and what the CPU renders from it.
//! `cargo run --release --example gpu_spike -- photo.ARW out-dir 1344x896 2688x1792 0x0`
//! (`0x0`: full size). Per size, in `out-dir/<w>x<h>/`: `spatial.f32` (the cached
//! spatial image, RGB f32), `cpu.rgba` (the developer's interactive render of it),
//! `ops.json` and `filmic.u16` (filmic's 3D table), read by `spikes/gpu/`.

use std::rc::Rc;
use std::time::Instant;

use rawtisserie_pipeline::ops::point::{FILMIC_LUT_SIZE, FilmicStage, PointOps, gpu};
use rawtisserie_pipeline::params::{EditParams, Filmic};
use rawtisserie_pipeline::{Developer, Quality, RenderSize};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let bytes = std::fs::read(&args[1])?;
    let out = std::path::Path::new(&args[2]);
    let mut dev = Developer::from_bytes(&bytes)?;
    let params = EditParams::default_for(dev.metadata());
    let as_shot = dev.photo().as_shot_illuminant;
    let filmic = params.get::<Filmic>().map(|f| Rc::new(FilmicStage::new(f, Some(FILMIC_LUT_SIZE))));
    let ops = PointOps::with_filmic(&params, as_shot, filmic);
    let (json, table) = gpu::describe(&ops)?;
    for size in &args[3..] {
        let (w, h) = size.split_once('x').ok_or("size: WxH")?;
        let size = RenderSize::fit(w.parse()?, h.parse()?);
        // Filmic renders exactly while its settings change, through its table once they
        // stay (the third render here): what other sliders' drags render with.
        dev.render(&params, size, Quality::Interactive);
        dev.render(&params, size, Quality::Interactive);
        let reference = dev.render(&params, size, Quality::Interactive);
        let img = dev.spatial_image(&params, size);
        let t = Instant::now();
        let cpu = ops.render(img);
        let ms = t.elapsed().as_secs_f64() * 1e3;
        assert!(cpu.data == reference.data, "the spike's ops render as the developer does");
        let dir = out.join(format!("{}x{}", img.width, img.height));
        std::fs::create_dir_all(&dir)?;
        let floats: Vec<u8> = img.pixels.iter().flatten().flat_map(|v| v.to_le_bytes()).collect();
        std::fs::write(dir.join("spatial.f32"), floats)?;
        std::fs::write(dir.join("cpu.rgba"), &cpu.data)?;
        // What exports and the first frames of a filmic drag show: filmic exactly.
        let exact =
            PointOps::with_filmic(&params, as_shot, params.get::<Filmic>().map(|f| Rc::new(FilmicStage::new(f, None))));
        std::fs::write(dir.join("exact.rgba"), exact.render(img).data)?;
        let mut json = json.clone();
        json["width"] = img.width.into();
        json["height"] = img.height.into();
        json["cpuMs"] = ms.into();
        json["recipe"] = serde_json::to_value(&params)?;
        json["asShot"] = serde_json::to_value(as_shot)?;
        std::fs::write(dir.join("ops.json"), serde_json::to_string(&json)?)?;
        let table: Vec<u8> = table.iter().flat_map(|v| v.to_le_bytes()).collect();
        std::fs::write(dir.join("filmic.u16"), table)?;
        println!(
            "{}×{}: point pass {ms:.1} ms native, one thread ({:.0} ns/px)",
            img.width,
            img.height,
            ms * 1e6 / (img.width * img.height) as f64
        );
    }
    Ok(())
}
