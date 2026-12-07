//! Make a small RAW file for the landing page's demo developer: a DNG whose Bayer mosaic is
//! the photo's binned down, so it's a few MB yet still a RAW file the pipeline develops
//! from the sensor's data (demosaic, camera matrices, white balance as shot).
//!
//! ```sh
//! cargo run --release --example demo_raw -- photo.ARW out.dng 1800
//! ```
//!
//! The last argument is the long side wanted, in photosites; the binning factor is the
//! largest that keeps at least that. Each photosite of the result is the mean of the
//! `k × k` photosites of its colour in a `2k × 2k` block, so the CFA pattern is kept.
//! Only 2×2 CFAs (Bayer): X-Trans and linear files are refused. The original isn't
//! embedded, and lens corrections in maker notes are lost (not DNG tags).

use std::io::Cursor;

use rawler::decoders::{RawDecodeParams, RawPhotometricInterpretation};
use rawler::dng::writer::DngWriter;
use rawler::dng::{CropMode, DNG_VERSION_V1_4, DngCompression, DngPhotometricConversion};
use rawler::rawsource::RawSource;
use rawler::tags::{ExifTag, TiffCommonTag};
use rawler::{RawImage, RawImageData};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let [_, input, output, long_side] = args.as_slice() else {
        eprintln!("usage: demo_raw <photo> <out.dng> <long side>");
        std::process::exit(2);
    };
    let long_side: usize = long_side.parse().expect("long side in photosites");

    let source = RawSource::new(input.as_ref()).expect("readable file");
    let decoder = rawler::get_decoder(&source).expect("a RAW file rawler knows");
    let params = RawDecodeParams::default();
    let mut raw = decoder.raw_image(&source, &params, false).expect("decoded");
    let metadata = decoder.raw_metadata(&source, &params).expect("metadata");

    bin(&mut raw, long_side);

    let mut buffer = Cursor::new(Vec::new());
    let mut dng = DngWriter::new(&mut buffer, DNG_VERSION_V1_4).expect("writer");
    let mut frame = dng.subframe_on_root(0);
    frame
        .raw_image(&raw, CropMode::None, DngCompression::Lossless, DngPhotometricConversion::Original, 1)
        .expect("raw image written");
    frame.finalize().expect("frame written");
    dng.load_base_tags(&raw).expect("base tags");
    dng.load_metadata(&metadata).expect("metadata written");
    if !dng.root_ifd().contains(ExifTag::Orientation) {
        dng.root_ifd_mut().add_tag(ExifTag::Orientation, raw.orientation.to_u16());
    }
    dng.root_ifd_mut().add_tag(TiffCommonTag::Software, "RAWtisserie demo_raw");
    // Maker notes describe the original file (its lens data, its layout): not this one.
    dng.exif_ifd_mut().remove_tag(ExifTag::MakerNotes);
    dng.close().expect("DNG closed");
    let bytes = buffer.into_inner();
    std::fs::write(output, &bytes).expect("written");
    println!("{output}: {}×{}, {} KB", raw.width, raw.height, bytes.len() / 1024);
}

/// Bin the mosaic in place to at least `long_side` on its long side, cropped to the
/// recommended area first (from an even photosite, so the pattern only shifts by whole cells).
fn bin(raw: &mut RawImage, long_side: usize) {
    let RawPhotometricInterpretation::Cfa(config) = &raw.photometric else {
        panic!("not a mosaic");
    };
    let cfa = config.cfa.clone();
    assert!(raw.cpp == 1 && cfa.width == 2 && cfa.height == 2, "only Bayer mosaics");

    let full = raw.crop_area.or(raw.active_area);
    let (x0, y0, w, h) = match full {
        Some(r) => (r.p.x, r.p.y, r.d.w, r.d.h),
        None => (0, 0, raw.width, raw.height),
    };
    // Start on the cell grid of the file (CFA and black levels repeat every 2 photosites).
    let (x0, y0) = ((x0 + 1) & !1, (y0 + 1) & !1);
    let (w, h) = (w.saturating_sub(1), h.saturating_sub(1));
    let k = (w.max(h) / long_side).max(1);
    let (cols, rows) = (w / (2 * k), h / (2 * k));
    let (out_w, out_h) = (cols * 2, rows * 2);

    let samples: Vec<f32> = match &raw.data {
        RawImageData::Integer(v) => v.iter().map(|&s| s as f32).collect(),
        RawImageData::Float(v) => v.clone(),
    };
    let stride = raw.width;
    let mut out = vec![0u16; out_w * out_h];
    let n = (k * k) as f32;
    for oy in 0..out_h {
        let (cell_y, dy) = (oy / 2, oy % 2);
        for ox in 0..out_w {
            let (cell_x, dx) = (ox / 2, ox % 2);
            let mut sum = 0.0;
            for i in 0..k {
                let y = y0 + 2 * (cell_y * k + i) + dy;
                let row = &samples[y * stride..];
                for j in 0..k {
                    sum += row[x0 + 2 * (cell_x * k + j) + dx];
                }
            }
            out[oy * out_w + ox] = (sum / n).round().clamp(0.0, u16::MAX as f32) as u16;
        }
    }

    let shifted = cfa.shift(x0, y0);
    raw.camera.cfa = shifted.clone();
    if let RawPhotometricInterpretation::Cfa(config) = &mut raw.photometric {
        config.cfa = shifted;
    }
    raw.blacklevel = raw.blacklevel.shift(x0, y0);
    raw.data = RawImageData::Integer(out);
    raw.width = out_w;
    raw.height = out_h;
    raw.active_area = None;
    raw.crop_area = None;
    raw.blackareas.clear();
    println!("binned {k}×{k}: {w}×{h} → {out_w}×{out_h}");
}
