//! The [`Developer`]: one decoded RAW file, rendered as many times as needed.

use crate::decode::{self, RawPhoto};
use crate::demosaic;
use crate::image::{Image, Mask, Region, Rgb, Rgba8};
use crate::maps::{self, MapFingerprints, MapKind, PhotoMap, PhotoMaps};
use crate::metadata::PhotoMetadata;
use crate::output::ColorSpace;
use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::lens::LensProfile;

use crate::Result;
use crate::ops::blend::Blend;
use crate::ops::calibration::{self, Detection};
use crate::ops::clipping::{self, MaskPart, MaskView, Overlays};
use crate::ops::clut::ClutStore;
use crate::ops::color_balance;
use crate::ops::diffuse::{DiffuseOp, Planes};
use crate::ops::glow::{self, GlowOp};
use crate::ops::grain::{self, GrainOp};
use crate::ops::lines::{self, GuideLine, Segment};
use crate::ops::mask::{self, Drawn, MaskPlane, MaskStage, RasterParts, Selection, SourceMask};
use crate::ops::multiple_exposure::{ExposureStore, Layer, LayerMask};
use crate::ops::perspective::{self, Fit, FitMode, Guide, Perspective};
use crate::ops::point::{self, FILMIC_LUT_SIZE, FilmicStage, PointOps};
use crate::ops::primaries::{ColorPrimariesStage, FieldWeights, WeightsKey};
use crate::ops::retouch::{self, Saved, Stamp};
use crate::ops::tone_curve::{self, InputHistogram, Local};
use crate::ops::{equalizer, filmic, geometry};
use crate::params::{
    self, ColorPrimaries, ContrastEqualizer, EditParams, Filmic, Geometry, Glow, Lens, Module, ModuleInstance,
    ModuleKind,
};

mod denoising;
mod sample;
pub use denoising::{DenoiseJob, DenoiseKey, DenoiseStatus};
pub use sample::{ModuleRead, PICK_PIXELS, PixelSample};

/// Interactive renders may approximate (filmic's 3D lookup table, within 1–2 levels
/// for 99.9 % of pixels); final renders (exports, thumbnails) are exact.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Quality {
    Interactive,
    #[default]
    Final,
}

/// Bounding box for a render; the image is fitted inside it, never upscaled.
/// `0` means unbounded on that axis.
#[derive(Clone, Copy, Debug, Default)]
pub struct RenderSize {
    pub max_width: u32,
    pub max_height: u32,
    /// Render only this part of the fitted image (output pixels, clipped to it), e.g.
    /// what a zoomed-in view shows. Only the photosites under it are developed.
    pub region: Option<Region>,
}

impl RenderSize {
    pub const FULL: RenderSize = RenderSize { max_width: 0, max_height: 0, region: None };

    pub const fn fit(max_width: u32, max_height: u32) -> Self {
        Self { max_width, max_height, region: None }
    }

    /// Only `region` of the fitted image.
    pub const fn with_region(self, region: Region) -> Self {
        Self { region: Some(region), ..self }
    }
}

/// The id of a new spatial image. Unique in the process, not just in one developer:
/// what keeps an image by its id (the GPU pass's texture, the pool's strips) outlives the
/// developer, which the page makes anew for each photo, and a new photo's first image of
/// the same size must not pass for the last one's.
fn next_spatial_id() -> u64 {
    static LAST: AtomicU64 = AtomicU64::new(0);
    LAST.fetch_add(1, Ordering::Relaxed) + 1
}

/// Holds a decoded RAW file plus caches of intermediate images, so that re-rendering
/// with different parameters (e.g. dragging a slider) only re-runs the stages that
/// are affected:
///
/// ```text
///  base        demosaic/bin, reference WB, camera → working       keyed by binning factor
///              then retouch spots, in place                       keyed by the spots and their shapes
///   └ geometry  lens, orientation, straighten, crop, resample    keyed by the above + lens + geometry + output size (3 sizes kept)
///      ├ masks  drawn parts of the instances' masks, feathered    keyed by the above + the masks' shapes and feather
///      └ detail diffuse, equalizer, glow, grain instances keyed by the above + their parameters (and masks) at this scale
///         ├ masks of point modules feathered whole, and of tone   keyed by the above + the point modules before them
///         │ curves preserving detail
///         └ point ops (exposure … tone mapping → sRGB)            always re-run, one fused pass, reading the masks
/// ```
///
/// A mask's drawn part depends only on its shapes and the geometry, so it is cached
/// with the spatial stages and handed to the point operations as planes next to the
/// spatial image ([`spatial`](Developer::spatial)); its parametric part is per pixel.
///
/// A render of a region (a zoomed-in view) develops only the photosites under it, in a
/// "patch" of the base at the region's own binning factor, kept for nearby regions. Its
/// geometry stage renders the region with a margin for the detail stages to read, so
/// that it gives the same pixels as the whole image at that size would.
///
/// Retouching changes the base (or patch) in place, remembering what each spot
/// overwrote: changing the spots puts those pixels back and applies the new ones. A
/// patch covers what the spots touching its region read (`retouch::needed`).
///
/// Clipping indicators are painted on the result when asked for. Sensor clipping
/// needs a mask of saturated photosites, built on demand next to the base and
/// resampled like the geometry stage (cached per slot).
///
/// The detail stages run before exposure, white balance and saturation, so the most-used
/// sliders never invalidate them. Diffuse scales the image to the level its parameters
/// are tuned for (`ops::diffuse`), and the contrast equalizer works on log luminance, so
/// exposure doesn't affect it either.
pub struct Developer {
    /// Shared with [`sibling`](Self::sibling)s.
    photo: Rc<RawPhoto>,
    base: Option<(usize, Image)>,
    /// `Layer::key` of the multiple exposure blended into the base.
    base_layer: u64,
    /// The photos multiple exposures may blend in; shared with [`sibling`](Self::sibling)s.
    exposures: Rc<RefCell<ExposureStore>>,
    /// The photo's maps (depth, sky), which masks' map parts read (see
    /// [`set_map`](Self::set_map)); shared with [`sibling`](Self::sibling)s.
    maps: Rc<RefCell<PhotoMaps>>,
    /// The spots applied to the base.
    base_retouch: Retouched,
    /// Part of a base image, for region renders.
    patch: Option<Patch>,
    /// Spatial-stage caches per output size (and region), most recently used first.
    /// The interactive case uses a reduced "draft" size while dragging and full size
    /// after; zoomed in, the visible region too.
    slots: Vec<Slot>,
    /// Last id given to a spatial image (see [`spatial_image_id`](Self::spatial_image_id)),
    /// from [`next_spatial_id`]: unique among every developer of the process.
    last_id: u64,
    point_ops: PointOpsCache,
    /// The last instance input computed ([`module_input`](Self::module_input)): its
    /// overlays and measures read it on every frame while that instance is edited, and
    /// it changes only with the spatial image or the modules before the instance.
    input: Option<(InputKey, Rc<[Rgb]>)>,
    /// Saturated photosites at the base's resolution, built on demand.
    sensor_clip: Option<(usize, Mask)>,
    /// Outputs of detail steps computed elsewhere (see [`next_detail_job`](Self::next_detail_job)),
    /// by [`step_key`], until a render uses them; most recent last.
    offloaded: Vec<(u64, Offloaded)>,
    /// Whether to keep detail steps' outputs ([`keep_detail_steps`](Self::keep_detail_steps)),
    /// and those of the last pass, by [`step_key`]: all but its last active step's.
    keep_steps: bool,
    kept_steps: Vec<(u64, Image)>,
    /// Masks feathered whole measured elsewhere (see [`next_mask_job`](Self::next_mask_job)),
    /// by [`mask_key`], until a render uses them; most recent last.
    measured: Vec<(u64, MeasuredMask)>,
    /// Raw denoise: models, tiles, and the denoised photo (see `denoising.rs`).
    denoising: denoising::Denoising,
    /// Multiple exposure's input and mask over the last render asked for them (see
    /// [`on_base`](Self::on_base)), by what they depend on.
    on_base: Option<(u64, Rc<OnBase>)>,
}

/// What [`Developer::on_base`] gives: multiple exposure's input (this photo alone,
/// through the geometry) and its mask, over a render's region.
pub(crate) struct OnBase {
    pub input: Vec<Rgb>,
    /// `None` without a mask.
    pub mask: Option<Vec<f32>>,
}

/// Most detail outputs kept for the next render.
const MAX_OFFLOADED: usize = 8;
/// How many measured masks are kept until used (a few planes of a render each).
const MAX_MEASURED: usize = 4;

/// A detail step's output computed elsewhere ([`Developer::next_detail_job`]).
enum Offloaded {
    Image(Image),
    /// The step's input, with these pixels (`[x0, y0, x1, y1]`, row by row) in place: a
    /// glow changes only the box it reaches.
    Patch([usize; 4], Vec<Rgb>),
}

impl Offloaded {
    /// The step's output from its input, this kept.
    fn output(&self, mut input: Image) -> Image {
        match self {
            Offloaded::Image(img) => img.clone(),
            Offloaded::Patch(patch, values) => {
                GlowOp::finish(&mut input, *patch, values);
                input
            }
        }
    }

    /// The same, using this up.
    fn into_output(self, mut input: Image) -> Image {
        match self {
            Offloaded::Image(img) => img,
            Offloaded::Patch(patch, values) => {
                GlowOp::finish(&mut input, patch, &values);
                input
            }
        }
    }
}

/// Where a detail pass over `steps` may start (the index of the step after which it
/// does): after the last step whose output is kept (`kept`, by `keys`), if no step up to
/// it has a mask or is a raster source, which the pass would have to measure.
fn kept_start(steps: &[DetailStep], keys: &[u64], kept: &[(u64, Image)]) -> Option<usize> {
    let clear = steps.iter().take_while(|s| s.mask.is_none() && !s.source).count();
    (0..clear).rev().find(|&i| steps[i].active && kept.iter().any(|(k, _)| *k == keys[i]))
}

/// What [`detail_pass`] does with a step: its output (computed elsewhere), computed
/// here, or stop there.
enum Offload {
    Done(Image),
    /// Computed here, from its input (given back).
    Here(Image),
    Stop,
}

/// A detail step for the caller to compute ([`Developer::next_detail_job`]).
#[derive(Clone, Debug)]
pub enum DetailJob {
    Diffuse(DiffuseJob),
    Equalizer(EqualizerJob),
    Glow(GlowStepJob),
    Grain(GrainStepJob),
}

impl DetailJob {
    /// Identifies the step and its input, for the `provide_*` methods.
    pub fn key(&self) -> u64 {
        match self {
            DetailJob::Diffuse(j) => j.key,
            DetailJob::Equalizer(j) => j.key,
            DetailJob::Glow(j) => j.key,
            DetailJob::Grain(j) => j.key,
        }
    }
}

/// A film grain step for the GPU ([`GrainOp::gpu`]), handed back with
/// [`Developer::provide_grain`].
#[derive(Clone, Debug)]
pub struct GrainStepJob {
    pub key: u64,
    pub job: Box<grain::GrainJob>,
}

/// A contrast equalizer step for the GPU: its bands ([`equalizer::gpu`]) over its
/// input's values ([`equalizer::prepare`]), handed back with
/// [`Developer::provide_equalizer`].
#[derive(Clone, Debug)]
pub struct EqualizerJob {
    pub key: u64,
    pub width: usize,
    pub height: usize,
    pub gpu: equalizer::GpuEqualizer,
    pub values: Vec<[f32; 4]>,
}

/// A glow step for the GPU ([`GlowOp::gpu`]), handed back with [`Developer::provide_glow`].
#[derive(Clone, Debug)]
pub struct GlowStepJob {
    pub key: u64,
    pub job: glow::GlowJob,
}

/// A point module's mask feathered whole, to measure on its input elsewhere (the GPU,
/// [`Developer::next_mask_job`]) and hand back with [`Developer::provide_mask`]: its
/// input is the image of [`Developer::mask_job_image`] through `input`'s steps (reading
/// `planes`), where the mask's selection (`input`'s overlay, a `mask`) is measured.
pub struct MaskJob {
    /// For [`Developer::provide_mask`].
    pub key: u64,
    /// Changes with [`Developer::mask_job_image`] (and only then).
    pub image_key: u64,
    pub width: usize,
    pub height: usize,
    /// The steps before the instance, and its mask's selection (times its drawn part).
    pub input: point::gpu::GpuOverlay,
    /// The planes the input's steps and the drawn part read, over the image.
    pub planes: Vec<MaskPlane>,
    /// Whether feathering reads the guide ([`mask::guide_values`] of the input): with
    /// `guide_constants`, how the GPU computes it.
    pub guide: bool,
    pub guide_constants: (f32, f32),
    /// The mask (its selection) and its drawn part's plane, if it has one.
    mask: params::Mask,
    drawn: Option<String>,
}

impl MaskJob {
    /// What the GPU must measure, from [`Developer::mask_job_image`]'s `img`.
    pub fn measure_on_cpu(&self, img: &Image) -> MeasuredMask {
        let input = self.input.input_on_cpu(img, &self.planes);
        let stage = MaskStage::parametric(&self.mask);
        let drawn = self.planes.iter().find(|q| Some(&q.id) == self.drawn.as_ref());
        let values =
            input.iter().enumerate().map(|(k, px)| stage.eval(*px, drawn.map_or(1.0, |q| q.alpha[k]))).collect();
        let guide = if self.guide {
            mask::guide_values(&Image { width: img.width, height: img.height, pixels: input })
        } else {
            Vec::new()
        };
        MeasuredMask { values, guide }
    }
}

/// A mask feathered whole measured elsewhere ([`MaskJob`]), before feathering: its
/// selection on the input times its drawn part, and the input's [`mask::guide_values`]
/// (empty when feathering reads none).
#[derive(Clone, Debug)]
pub struct MeasuredMask {
    pub values: Vec<f32>,
    pub guide: Vec<f32>,
}

/// The first mask feathered whole that hasn't been measured ([`Developer::point_masks`]):
/// its [`mask_key`], its place in the key's masks, and the planes made before it.
#[derive(Debug)]
struct PendingMask {
    key: u64,
    index: usize,
    planes: Vec<MaskPlane>,
}

/// A diffuse step for the caller to compute, one channel at a time if it likes (see
/// [`Developer::next_diffuse_job`]).
#[derive(Clone, Debug)]
pub struct DiffuseJob {
    /// Identifies the step and its input, for [`Developer::provide_diffuse`].
    pub key: u64,
    pub params: params::Diffuse,
    /// Output pixels per full-resolution pixel: with `params`, [`DiffuseOp::new`]'s arguments.
    pub scale: f32,
    pub width: usize,
    pub height: usize,
    /// The step's input, prepared ([`DiffuseOp::prepare`]): diffuse each plane with
    /// [`DiffuseOp::diffuse_plane`].
    pub planes: Planes,
}

/// Point-operation stages compiled for recent parameters, so that dragging one slider
/// doesn't rebuild the tables of the others.
#[derive(Default)]
pub struct PointOpsCache {
    /// Filmic, compiled for the last parameters (and LUTs after it) used interactively.
    filmic: Option<(Filmic, Rc<FilmicStage>)>,
    /// Colour primaries tables used by the last render.
    primaries: Vec<(ColorPrimaries, Rc<ColorPrimariesStage>)>,
    /// What those tables are built from besides the edits, for the last settings used.
    primaries_weights: Option<Rc<FieldWeights>>,
    /// The creative LUTs recipes can use, by id.
    pub luts: ClutStore,
    /// The screen's space, which interactive renders are for (`set_display`).
    display: ColorSpace,
}

/// The point operations alone, over a fixed image: typically one strip of a
/// [`Developer`]'s spatial image, rendered in a worker of a pool.
pub struct PointRenderer {
    image: Image,
    /// The drawn planes of the masks over the same pixels.
    masks: Vec<MaskPlane>,
    as_shot: Option<[f32; 2]>,
    cache: PointOpsCache,
}

impl PointRenderer {
    /// `as_shot`: the photo's as-shot light ([`RawPhoto::as_shot_illuminant`]).
    pub fn new(image: Image, as_shot: Option<[f32; 2]>) -> Self {
        Self::with_masks(image, Vec::new(), as_shot)
    }

    /// With the drawn planes of the masks over `image` (the same rows of
    /// [`Developer::spatial`]'s).
    pub fn with_masks(image: Image, masks: Vec<MaskPlane>, as_shot: Option<[f32; 2]>) -> Self {
        Self { image, masks, as_shot, cache: PointOpsCache::default() }
    }

    /// Work on another strip, keeping the loaded LUTs and compiled stages.
    pub fn set_image(&mut self, image: Image, masks: Vec<MaskPlane>, as_shot: Option<[f32; 2]>) {
        (self.image, self.masks, self.as_shot) = (image, masks, as_shot);
    }

    /// The creative LUTs recipes can use: give it the same ones as the [`Developer`].
    pub fn luts_mut(&mut self) -> &mut ClutStore {
        &mut self.cache.luts
    }

    /// The screen's space: give it the same as the [`Developer`]'s.
    pub fn set_display(&mut self, space: ColorSpace) {
        self.cache.set_display(space);
    }

    /// Same pixels as [`Developer::render`] gives for these rows.
    pub fn render(&mut self, params: &EditParams, quality: Quality) -> Rgba8 {
        self.cache.render_ops(params, self.as_shot, quality).render_masked(&self.image, &self.masks)
    }
}

const MAX_SLOTS: usize = 3;
/// Most a region render develops around the region for the detail stages to read (in
/// output pixels): wider blurs and equalizer bands are approximated at its edges. Not
/// a glow's, which would show the regions' seams.
const MAX_PADDING: usize = 1024;

/// A patch extends this fraction of its size past what a region render needs.
const PATCH_MARGIN: usize = 8;

/// `at`, a part of the base image for `factor`.
struct Patch {
    factor: usize,
    at: Region,
    /// `Layer::key` of the multiple exposure blended in.
    layer: u64,
    /// Retouched as `retouch` says.
    image: Image,
    retouch: Retouched,
    /// Saturated photosites at the patch's pixels, built on demand.
    sensor_clip: Option<Mask>,
}

/// The retouch spots applied to an image in place, and what they overwrote.
#[derive(Default)]
struct Retouched {
    /// `retouch::key` of the stamps; 0 for none.
    key: u64,
    saved: Vec<Saved>,
}

impl Retouched {
    /// Make `img` (pixels `at` of a `frame`-sized base) retouched with `stamps`.
    fn update(&mut self, img: &mut Image, at: Region, frame: (usize, usize), stamps: &[Stamp], key: u64, scale: f32) {
        if self.key == key {
            return;
        }
        retouch::restore(img, at, std::mem::take(&mut self.saved));
        self.saved = retouch::apply(img, at, frame, stamps, scale);
        self.key = key;
    }
}

/// What the spatial stages give for a render size.
#[derive(Clone, Debug, PartialEq)]
struct Plan {
    /// Size of the whole fitted image.
    frame: (usize, usize),
    scale: f32,
    /// What is rendered: the whole frame, or the region asked for.
    region: Region,
    /// Whether the region's pixels come from a patch rather than the whole base.
    patch: bool,
    /// `region` plus what the detail steps and mask feathering read around it.
    padded: Region,
    steps: Vec<DetailStep>,
    /// The drawn masks of the enabled instances, by id.
    drawn: Vec<(String, Drawn)>,
}

impl Plan {
    /// Whether the geometry stage's output goes through more spatial work: detail steps,
    /// or a crop of the margin around the region.
    fn has_detail(&self) -> bool {
        !self.steps.is_empty() || self.padded != self.region
    }
}

struct Slot {
    frame: (usize, usize),
    region: Region,
    /// Changes whenever the image the spatial stages give for this size, or the planes
    /// over it, do.
    id: u64,
    /// Changes whenever the image does (not its planes alone).
    image_id: u64,
    geometry: Option<(GeometryKey, Image)>,
    /// The drawn masks over `geometry`'s pixels.
    masks: Option<DrawnMasks>,
    detail: Option<Detail>,
    /// With masks of point modules feathered whole: those and the drawn ones, over
    /// `region` (what the point operations read).
    point_masks: Option<(PointMasksKey, Vec<MaskPlane>)>,
    /// `sensor_clip` through the geometry stage.
    sensor_clip: Option<(GeometryKey, Mask)>,
}

#[derive(Clone, Debug, PartialEq)]
struct GeometryKey {
    base_factor: usize,
    /// `Layer::key` of the multiple exposure blended into the base.
    layer: u64,
    /// `retouch::key` of the spots applied to the base.
    retouch: u64,
    transform: geometry::Transform,
    /// The whole fitted image.
    width: usize,
    height: usize,
    /// What is rendered of it.
    region: Region,
}

#[derive(Clone, Debug, PartialEq)]
struct MasksKey {
    geometry: GeometryKey,
    drawn: Vec<(String, Drawn)>,
}

/// The drawn parts of the masks over the geometry stage's pixels (`MasksKey`).
struct DrawnMasks {
    key: MasksKey,
    /// Those without raster shapes, by instance id.
    planes: Vec<MaskPlane>,
    /// The same cropped to the slot's region: what the point operations read, unless
    /// `Slot::point_masks` has more.
    cropped: Vec<MaskPlane>,
    /// Those with raster shapes, by instance id, completed once their sources' masks are
    /// known (`mask::RasterParts`).
    rasters: Vec<(String, RasterParts)>,
}

impl DrawnMasks {
    fn raster(&self, id: &str) -> Option<&RasterParts> {
        self.rasters.iter().find(|(i, _)| i == id).map(|(_, p)| p)
    }
}

/// The detail stage's output.
struct Detail {
    key: DetailKey,
    /// Over the padded region, when it differs from `image`'s.
    padded: Option<Image>,
    /// Over the region.
    image: Image,
    /// The masks of the masked steps over the region (for the mask overlay).
    step_masks: Vec<MaskPlane>,
    /// The masks of the steps that are raster sources, over the padded region.
    sources: Vec<(String, SourceMask)>,
}

/// What the masks of point modules feathered whole, and those of tone curves preserving
/// detail, are computed from.
#[derive(Clone, Debug, PartialEq)]
struct PointMasksKey {
    geometry: GeometryKey,
    steps: Vec<DetailStep>,
    drawn: Vec<(String, Drawn)>,
    /// In pipeline order: each one's instance id, the enabled point modules before it,
    /// and what it is.
    masks: Vec<(String, Vec<ModuleInstance>, PointMask)>,
    /// The push before those modules ([`EditParams::exposure_push`]).
    push: f32,
}

/// A plane computed on a point module's input.
#[derive(Clone, Debug, PartialEq)]
enum PointMask {
    /// Its drawn part, which has raster shapes (completed with their sources' masks).
    Raster,
    /// Its mask, feathered whole.
    Whole(params::Mask),
    /// A tone curve's mask, preserving detail: its statistics (`tone_curve::plane_ids`).
    Tones(Local),
    /// The mask it applies (`None`: it has none), which a later raster shape reads.
    Source(Option<params::Mask>),
}

#[derive(Clone, Debug, PartialEq)]
struct DetailKey {
    geometry: GeometryKey,
    /// The active detail instances (and the raster sources), in pipeline order.
    steps: Vec<DetailStep>,
}

/// What an instance's input depends on ([`Developer::module_input`]).
#[derive(Clone, Debug, PartialEq)]
struct InputKey {
    /// The spatial image's id (its drawn planes included).
    spatial: u64,
    /// Whether it's a point module's, through the point modules `before` it.
    point: bool,
    before: EditParams,
}

/// A spatial instance, with its parameters at the output size, and its mask.
#[derive(Clone, Debug, PartialEq)]
struct DetailStep {
    /// The instance's id.
    id: String,
    op: DetailOp,
    mask: Option<Box<StepMask>>,
    /// Whether it changes anything (a step that doesn't is kept only as a raster source).
    active: bool,
    /// Whether a later mask's raster shape reads its mask.
    source: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum DetailOp {
    /// `scale`: output pixels per full-resolution pixel.
    Diffuse { params: params::Diffuse, scale: f32 },
    /// `scale`: output pixels per full-resolution pixel.
    Equalizer { params: ContrastEqualizer, scale: f32 },
    /// `scale`: output pixels per full-resolution pixel.
    Glow { params: Glow, scale: f32 },
    /// `scale`: output pixels per full-resolution pixel.
    Grain { params: params::Grain, scale: f32 },
}

/// The mask of a spatial instance (with its drawn part resolved, so that the key
/// changes with its shapes).
#[derive(Clone, Debug, PartialEq)]
struct StepMask {
    id: String,
    mask: params::Mask,
    /// Its drawn planes ([`Drawn::segments`]).
    drawn: Vec<Drawn>,
}

impl PointOpsCache {
    /// Without its compiled stages: the LUTs and the display stay.
    fn emptied(&mut self) -> Self {
        Self { luts: std::mem::take(&mut self.luts), display: self.display, ..Default::default() }
    }

    /// Renders for a screen showing `space` (sRGB by default; Display P3 on a wide-gamut
    /// screen): filmic maps them into it.
    pub fn set_display(&mut self, space: ColorSpace) {
        self.display = space;
    }

    pub fn display(&self) -> ColorSpace {
        self.display
    }

    /// The point operations for a render at this quality, for the screen's space.
    pub fn render_ops(&mut self, params: &EditParams, as_shot: Option<[f32; 2]>, quality: Quality) -> PointOps {
        let looks = point::looks_of(params, &self.luts);
        let filmic = params.get::<Filmic>().map(|f| self.filmic_stage(f, point::bakeable(&looks), quality));
        let space = self.display;
        self.ops(params, as_shot, filmic).for_space(space)
    }

    /// Final-quality point operations with output to `space` (exports).
    pub fn export_ops(&mut self, params: &EditParams, as_shot: Option<[f32; 2]>, space: ColorSpace) -> PointOps {
        let filmic = params.get::<Filmic>().map(|f| Rc::new(FilmicStage::for_space(f, None, space)));
        self.ops(params, as_shot, filmic).for_space(space)
    }

    /// The point operations, with colour primaries tables from cache when possible.
    fn ops(&mut self, params: &EditParams, as_shot: Option<[f32; 2]>, filmic: Option<Rc<FilmicStage>>) -> PointOps {
        let cache = std::mem::take(&mut self.primaries);
        let mut weights = self.primaries_weights.take();
        let mut used = Vec::new();
        let luts = &self.luts;
        let ops = PointOps::with_stages(
            params,
            as_shot,
            filmic,
            &mut |p| {
                let stage = match cache.iter().find(|(q, _)| q == p) {
                    Some((_, stage)) => stage.clone(),
                    None => {
                        // Moving a primary keeps the weights; only gamut coverage and
                        // smoothing rebuild them (~10× the cost of a table).
                        let w = match &weights {
                            Some(w) if w.key() == WeightsKey::of(p) => w.clone(),
                            _ => Rc::new(FieldWeights::new(p)),
                        };
                        // While a slider is dragged, most of the previous table carries over.
                        let prev = cache.iter().map(|(_, s)| &**s).find(|s| s.key() == w.key());
                        let stage = Rc::new(ColorPrimariesStage::update(prev, p, &w));
                        weights = Some(w);
                        stage
                    }
                };
                used.push((p.clone(), stage.clone()));
                stage
            },
            luts,
        );
        self.primaries = used;
        self.primaries_weights = weights;
        ops
    }

    /// The point operations before filmic of `before` (the modules before an instance):
    /// what gives that instance's input. Colour primaries tables come from cache, and
    /// new ones join it without evicting those of the whole recipe.
    fn input_ops(&mut self, before: &EditParams, as_shot: Option<[f32; 2]>) -> PointOps {
        let cache = &mut self.primaries;
        let mut stage = |p: &ColorPrimaries| match cache.iter().find(|(q, _)| q == p) {
            Some((_, stage)) => stage.clone(),
            None => {
                let stage = Rc::new(ColorPrimariesStage::build(p));
                cache.push((p.clone(), stage.clone()));
                stage
            }
        };
        PointOps::with_stages(before, as_shot, None, &mut stage, &ClutStore::default())
    }

    /// Filmic for interactive renders: computed exactly right after its parameters
    /// change (e.g. while one of its sliders is dragged), then baked into a 3D lookup
    /// table, with the creative LUTs after it, once the same parameters are rendered
    /// again (other sliders, full-size render after a draft…). Choosing other LUTs
    /// isn't a drag: the table is rebuilt at once. `looks`: the LUTs it can hold
    /// ([`point::bakeable`]); dragging a LUT's opacity rebuilds it on every frame, at
    /// the cost of a filmic drag.
    fn filmic_stage(&mut self, p: &Filmic, looks: &[point::Look], quality: Quality) -> Rc<FilmicStage> {
        let space = self.display;
        if quality == Quality::Final {
            return Rc::new(FilmicStage::for_space(p, None, space));
        }
        let lut = match &self.filmic {
            Some((cached, stage)) if cached == p && stage.space() == space => {
                if stage.has_lut() && stage.has_looks(looks) {
                    return stage.clone();
                }
                Some(FILMIC_LUT_SIZE)
            }
            _ => None,
        };
        let stage = Rc::new(FilmicStage::with_looks(p, lut, looks, space));
        self.filmic = Some((p.clone(), stage.clone()));
        stage
    }
}

impl Developer {
    pub fn from_bytes(bytes: &[u8]) -> Result<Self> {
        Ok(Self::new(decode::decode(bytes)?))
    }

    pub fn new(photo: RawPhoto) -> Self {
        Self::with_photo(Rc::new(photo))
    }

    fn with_photo(photo: Rc<RawPhoto>) -> Self {
        Self {
            denoising: denoising::Denoising::new(Rc::clone(&photo)),
            photo,
            base: None,
            base_layer: 0,
            exposures: Rc::default(),
            maps: Rc::default(),
            base_retouch: Retouched::default(),
            patch: None,
            slots: Vec::new(),
            last_id: 0,
            point_ops: PointOpsCache::default(),
            input: None,
            sensor_clip: None,
            offloaded: Vec::new(),
            measured: Vec::new(),
            keep_steps: false,
            kept_steps: Vec::new(),
            on_base: None,
        }
    }

    /// Keep the outputs of the detail steps before the last, so that a render changing
    /// only later steps (dragging the last one's slider) starts from them: on in the
    /// interactive developer, where a step at 100 % reads millions of pixels. Each is the
    /// padded region's size, so it's off by default (exports, the server).
    pub fn keep_detail_steps(&mut self, keep: bool) {
        self.keep_steps = keep;
        if !keep {
            self.kept_steps = Vec::new();
        }
    }

    /// Another developer of the same photo, without copying it, with caches of its own:
    /// renders at very different sizes (e.g. thumbnails) there don't evict these. LUTs
    /// aren't shared: load them in each.
    pub fn sibling(&self) -> Developer {
        let mut dev = Self::with_photo(Rc::clone(&self.photo));
        dev.denoising = self.denoising.share();
        dev.exposures = Rc::clone(&self.exposures);
        dev.maps = Rc::clone(&self.maps);
        dev
    }

    /// The photo renders read now: the denoised one after a recipe with raw denoise.
    pub fn photo(&self) -> &RawPhoto {
        &self.photo
    }

    /// The photo as decoded, whatever the last recipe rendered: what's measured or copied
    /// of the file itself (its fast copy, its focus map) reads it.
    pub fn original_photo(&self) -> &RawPhoto {
        self.denoising.original().unwrap_or(&self.photo)
    }

    pub fn metadata(&self) -> &PhotoMetadata {
        &self.photo.metadata
    }

    /// Drop what was made from the base (the sizes' slots, point operations, diffuse
    /// planes), keeping the base: what a render then gives depends only on its keys and
    /// the base's binning factor, which a cached base keeps across sizes. For tests
    /// (`tests/cache_keys.rs`).
    #[doc(hidden)]
    pub fn release_all_but_base(&mut self) {
        self.slots.clear();
        self.kept_steps.clear();
        self.point_ops = self.point_ops.emptied();
        self.offloaded.clear();
        self.on_base = None;
    }

    /// Drop all cached intermediate images to free memory.
    pub fn release_cache(&mut self) {
        self.base = None;
        self.base_retouch = Retouched::default();
        self.patch = None;
        self.slots.clear();
        self.kept_steps.clear();
        self.point_ops = self.point_ops.emptied();
        self.input = None;
        self.sensor_clip = None;
        self.on_base = None;
    }

    /// The creative LUTs recipes can use (LUT instances whose table isn't there are
    /// skipped). Kept by [`release_cache`](Self::release_cache).
    pub fn luts(&self) -> &ClutStore {
        &self.point_ops.luts
    }

    pub fn luts_mut(&mut self) -> &mut ClutStore {
        &mut self.point_ops.luts
    }

    /// The photos multiple exposures may blend in (a recipe whose photo isn't there
    /// renders without it). Shared with [`sibling`](Self::sibling)s, and kept by
    /// [`release_cache`](Self::release_cache).
    pub fn exposures(&self) -> std::cell::Ref<'_, ExposureStore> {
        self.exposures.borrow()
    }

    pub fn exposures_mut(&self) -> std::cell::RefMut<'_, ExposureStore> {
        self.exposures.borrow_mut()
    }

    /// The photo's map of `kind` (`crate::maps`), which masks' parts of that kind read:
    /// without one they select everything. Kept by [`release_cache`](Self::release_cache);
    /// the planes reading it are keyed by its fingerprint, so they're made again.
    pub fn set_map(&self, kind: MapKind, map: Option<PhotoMap>) {
        debug_assert!(map.as_ref().is_none_or(|m| m.kind == kind));
        self.maps.borrow_mut().set(kind, map);
    }

    pub fn map(&self, kind: MapKind) -> Option<Rc<PhotoMap>> {
        self.maps.borrow().get(kind).cloned()
    }

    /// What the net of `kind` reads (`crate::maps`): the photo as a new import develops
    /// it, but without lens correction, upright, at the net's size, without raw denoise.
    /// Rendered by a [`sibling`](Self::sibling), so this developer's caches stay.
    pub fn map_input(&self, kind: MapKind) -> maps::ModelInput {
        let mut params = EditParams::default_for(self.metadata());
        params.remove(ModuleKind::Lens);
        params.modules.iter_mut().for_each(|m| m.auto_tune = false);
        let orient = self.photo.orientation;
        let (w, h) = (self.photo.width, self.photo.height);
        let (w, h) = if orient.swaps_axes() { (h, w) } else { (w, h) };
        let (mw, mh) = kind.model_size(w, h);
        // Depth's net takes the photo's shape; the sky's square input is stretched from a
        // render with the net's side on its short one.
        let (rw, rh) = match kind {
            MapKind::Depth => (mw, mh),
            MapKind::Sky => {
                let k = crate::sky::MODEL_SIDE as f32 / w.min(h).max(1) as f32;
                (((w as f32 * k).round() as usize).max(1), ((h as f32 * k).round() as usize).max(1))
            }
        };
        let mut dev = self.sibling();
        let img = dev.render(&params, RenderSize::fit(rw as u32, rh as u32), Quality::Final);
        maps::model_image(&img, mw, mh)
    }

    /// The map of `kind` from its net's answer to [`map_input`](Self::map_input):
    /// `values` over its `width × height`.
    pub fn map_from_net(
        &self,
        kind: MapKind,
        values: &[f32],
        width: usize,
        height: usize,
    ) -> std::result::Result<PhotoMap, String> {
        PhotoMap::from_net(kind, values, width, height, self.photo.orientation)
    }

    /// What map parts' keys hold: each map's fingerprint, 0 without one.
    fn map_fingerprints(&self) -> MapFingerprints {
        self.maps.borrow().fingerprints()
    }

    /// What `params` blends into the base, if anything.
    fn layer(&self, params: &EditParams) -> Option<Layer> {
        Layer::of(params, &self.photo, &self.exposures.borrow())
    }

    fn transform(&self, params: &EditParams) -> geometry::Transform {
        let identity = Geometry::default();
        let g = params.get::<Geometry>().unwrap_or(&identity);
        geometry::Transform {
            lens: params.get::<Lens>().and_then(|lens| {
                // Lensfun's profile from the recipe, else the file's embedded one.
                let profile = match &lens.lensfun {
                    Some(lensfun) => Arc::new(LensProfile::from_lensfun(lensfun)),
                    None => Arc::new(self.photo.lens.clone()?),
                };
                Some(geometry::LensChoice { profile, strengths: lens.strengths() })
            }),
            orient: self.photo.orientation.then(g.rotation % 4, g.flip_horizontal),
            angle: g.angle.clamp(-45.0, 45.0),
            perspective: Perspective::new(g, self.focal_length()),
            auto_crop: g.auto_crop,
            crop: g.crop.sanitized(),
        }
    }

    /// The focal length as a multiple of the frame's long side. Files don't record the
    /// sensor size, so it's read as a full-frame one (36 mm across the long side); 28 mm
    /// when it's unknown or too short for full frame (a small sensor's).
    fn focal_length(&self) -> f32 {
        let mm = self.photo.metadata.focal_length.filter(|f| f.is_finite() && *f >= 8.0).unwrap_or(28.0);
        mm as f32 / 36.0
    }

    /// `params` with the geometry reduced to its orientation: the frame perspective
    /// guides are detected and fitted in.
    fn unwarped(params: &EditParams) -> EditParams {
        let g = params.get::<Geometry>().cloned().unwrap_or_default();
        let mut plain = params.clone();
        *plain.get_mut::<Geometry>() =
            Geometry { rotation: g.rotation, flip_horizontal: g.flip_horizontal, ..Geometry::default() };
        plain
    }

    /// Straight lines for perspective correction, detected on the image before
    /// straightening and perspective (oriented, lens-corrected, uncropped) as rendered
    /// within `size`. Endpoints are in the sensor frame (normalised), as shapes'.
    pub fn detect_lines(&mut self, params: &EditParams, size: RenderSize) -> Vec<Segment> {
        self.sync_source(params);
        let plain = Self::unwarped(params);
        let (width, height, scale) = self.output_size(&plain, size);
        let transform = self.transform(&plain);
        let layer = self.layer(params);
        self.ensure_base(Self::binning(scale), layer.as_ref());
        let (_, base) = self.base.as_ref().expect("base was just built");
        let img = geometry::apply(base, &transform, width, height);
        let found =
            lines::detect(&img, self.focal_length() * width.max(height) as f32, 0.04 * width.max(height) as f32);
        let mapping = self.sensor_mapping(&plain);
        let to_sensor = |p: (f32, f32)| mapping.to_sensor(p.0 / width as f32, p.1 / height as f32);
        found.into_iter().map(|s| Segment { a: to_sensor(s.a), b: to_sensor(s.b), ..s }).collect()
    }

    /// Fit the perspective correction (and the straighten angle) to guide lines, whose
    /// endpoints are in the sensor frame (normalised): see [`perspective::fit`].
    pub fn fit_perspective(&self, params: &EditParams, guides: &[GuideLine], mode: FitMode) -> Option<Fit> {
        let plain = Self::unwarped(params);
        let mapping = self.sensor_mapping(&plain);
        let (ow, oh) = self.transform(&plain).oriented_size(self.photo.width as f32, self.photo.height as f32);
        let centred = |p: (f32, f32)| {
            let (x, y) = mapping.from_sensor(p.0, p.1);
            (((x - 0.5) * ow) as f64, ((y - 0.5) * oh) as f64)
        };
        let guides: Vec<Guide> =
            guides.iter().map(|g| Guide { a: centred(g.a), b: centred(g.b), vertical: g.vertical }).collect();
        perspective::fit(&guides, mode, (self.focal_length() * ow.max(oh)) as f64)
    }

    /// Maps points between the output frame of `params` and the sensor frame, where
    /// shapes live (both normalised).
    pub fn sensor_mapping(&self, params: &EditParams) -> geometry::SensorMapping {
        geometry::SensorMapping::new(&self.transform(params), self.photo.width as f32, self.photo.height as f32)
    }

    /// Output dimensions and scale (output pixels per full-resolution pixel).
    pub fn output_size(&self, params: &EditParams, size: RenderSize) -> (usize, usize, f32) {
        let t = self.transform(params);
        let (cw, ch) = t.cropped_size(self.photo.width as f32, self.photo.height as f32);
        let mut scale = 1.0f32;
        if size.max_width > 0 {
            scale = scale.min(size.max_width as f32 / cw);
        }
        if size.max_height > 0 {
            scale = scale.min(size.max_height as f32 / ch);
        }
        let w = ((cw * scale).round() as usize).max(1);
        let h = ((ch * scale).round() as usize).max(1);
        (w, h, scale)
    }

    /// The part of the [`output_size`](Self::output_size) image that a render within
    /// `size` gives: its region, clipped (at least one pixel), or all of it.
    pub fn output_region(&self, params: &EditParams, size: RenderSize) -> Region {
        let (width, height, _) = self.output_size(params, size);
        clip_region(size.region, width, height)
    }

    fn plan(&self, params: &EditParams, size: RenderSize) -> Plan {
        let (width, height, scale) = self.output_size(params, size);
        let region = clip_region(size.region, width, height);
        let maps = self.map_fingerprints();
        let steps = detail_steps(params, scale, maps);
        let drawn = mask::drawn_masks(params, maps);
        let patch = size.region.is_some();
        let padding = if patch {
            let detail = steps.iter().map(|s| s.margin((width, height))).sum::<usize>();
            let whole = params
                .modules
                .iter()
                .filter(|m| m.enabled && m.module.kind() > ModuleKind::MultipleExposure)
                .filter_map(mask::active)
                .filter(|m| m.feathers_whole());
            let whole = whole.map(|m| mask::feather_margin(m.feather, m.edge_aware, scale));
            let tones = params
                .modules
                .iter()
                .filter(|m| m.enabled)
                .filter_map(|m| Local::of(<params::ToneCurve as params::ModuleParams>::get(&m.module)?));
            let tones = tones.map(|l| l.reach((width, height)));
            let feather = drawn.iter().map(|(_, d)| d.margin(scale)).chain(whole).chain(tones).max().unwrap_or(0);
            // A raster shape reads its source's mask, feathered too, before its own feather.
            let feather = feather * (1 + drawn.iter().filter(|(_, d)| d.has_raster()).count());
            let padding = (detail + feather).next_multiple_of(32);
            // Light from past the margin would be missing from a glow, unevenly from one
            // region to the next: a wide one gets the whole frame, the same for every
            // region, so that panning reuses it (`prepare_slot`) rather than developing
            // most of the frame again for each.
            let wide_glow =
                steps.iter().any(|s| matches!(s.op, DetailOp::Glow { .. }) && s.margin((width, height)) > MAX_PADDING);
            if wide_glow { width.max(height) } else { padding.min(MAX_PADDING) }
        } else {
            0
        };
        let padded = region.padded(padding, width, height);
        Plan { frame: (width, height), scale, region, patch, padded, steps, drawn }
    }

    /// Binning factor of the base or patch the geometry stage reads for `plan`: whole
    /// renders reuse the base within a range of sizes; region renders use their own.
    fn plan_factor(&self, plan: &Plan) -> Option<usize> {
        if plan.patch { Some(Self::binning(plan.scale)) } else { self.base_factor_for(plan.scale) }
    }
    /// [`render`](Self::render)'s interactive point operations for the GPU (roadmap 2.8),
    /// or why they can't run there. They read [`spatial_image`](Self::spatial_image).
    /// The overlays of `overlays` that read an instance's input (a mask, a tone curve's
    /// view, a colour balance range), for the GPU to paint over its frame of `params`
    /// ([`paint_overlays`](Self::paint_overlays) paints them the same on the CPU): `None`
    /// without any, an error when the GPU can't (a spatial instance's, or several).
    pub fn gpu_overlay(
        &mut self,
        params: &EditParams,
        overlays: &Overlays,
    ) -> std::result::Result<Option<point::gpu::GpuOverlay>, String> {
        let requested = [
            overlays.mask.as_deref(),
            overlays.tone_curve.as_ref().map(|v| v.id.as_str()),
            overlays.tone_range.as_ref().map(|v| v.id.as_str()),
        ];
        let id = match requested.iter().flatten().collect::<Vec<_>>()[..] {
            [] => return Ok(None),
            [id] => *id,
            _ => return Err("several overlays".into()),
        };
        if let Some(why) = point::gpu::refusal(params) {
            return Err(why.into());
        }
        let Some(at) = params.modules.iter().position(|m| m.id == id) else {
            return Ok(Some(point::gpu::GpuOverlay::new(
                PointOps::with_filmic(params, None, None),
                serde_json::json!({ "kind": "none" }),
                Vec::new(),
                Vec::new(),
            )?));
        };
        let instance = &params.modules[at];
        let kind = instance.module.kind();
        if kind < ModuleKind::Exposure || kind == ModuleKind::Lut {
            return Err("an overlay of a module that isn't a point module before filmic".into());
        }
        self.sync_source(params);
        let (mut hues, mut tables) = (Vec::new(), Vec::new());
        let nothing = serde_json::json!({ "kind": "none" });
        let overlay = if overlays.mask.is_some() {
            let view = overlays.mask_view;
            if view.part.map_kind().is_some() {
                return Err("a view of a photo map".into());
            }
            if view.values {
                let colors = mask::ValueColors::new();
                let (mut json, table) = colors.gpu_json();
                hues = table.to_vec();
                json["kind"] = "values".into();
                json["part"] = match view.part {
                    MaskPart::Mask | MaskPart::Luminance => 0,
                    MaskPart::Saturation => 1,
                    MaskPart::Hue => 2,
                    MaskPart::Red => 3,
                    MaskPart::Green => 4,
                    MaskPart::Blue => 5,
                    MaskPart::Depth | MaskPart::Sky => unreachable!("refused above"),
                }
                .into();
                json
            } else if view.part == MaskPart::Mask {
                // As `mask_values`: an enabled instance's mask, all of it when it's inactive.
                match (instance.enabled, &instance.mask, mask::active(instance)) {
                    (true, Some(_), Some(m)) => {
                        let stage = MaskStage::new(m, Drawn::of(params, m).is_some());
                        let (mut json, t) = stage.gpu_json();
                        tables = t;
                        json["plane"] = if stage.drawn { id.into() } else { serde_json::Value::Null };
                        serde_json::json!({ "kind": "mask", "mask": json })
                    }
                    (true, Some(_), None) => serde_json::json!({ "kind": "all" }),
                    _ => nothing,
                }
            } else {
                // One part alone, as `paint_mask_view`.
                match &instance.mask {
                    Some(mask) => {
                        let alone = range_alone(mask, view);
                        if let Some(alone) = alone {
                            let (mut json, t) = MaskStage::new(&alone, false).gpu_json();
                            tables = t;
                            json["plane"] = serde_json::Value::Null;
                            serde_json::json!({ "kind": "mask", "mask": json })
                        } else {
                            nothing
                        }
                    }
                    None => nothing,
                }
            }
        } else if let Some(view) = &overlays.tone_curve {
            match <params::ToneCurve as params::ModuleParams>::get(&instance.module) {
                Some(p) => {
                    let mut json = tone_curve::view_gpu_json(p, id, view.channel.unwrap_or(0), view.node);
                    json["kind"] = "toneCurve".into();
                    json
                }
                None => nothing,
            }
        } else if let Some(view) = &overlays.tone_range {
            match <params::ColorBalance as params::ModuleParams>::get(&instance.module) {
                Some(p) => {
                    let mut json = color_balance::range_gpu_json(p, view.range);
                    json["kind"] = "toneRange".into();
                    json
                }
                None => nothing,
            }
        } else {
            nothing
        };
        let before = EditParams {
            version: params.version,
            modules: params.modules[..at].to_vec(),
            shapes: params.shapes.clone(),
            exposure_push: params.exposure_push,
        };
        let ops = self.point_ops.input_ops(&before, self.photo.as_shot_illuminant);
        point::gpu::GpuOverlay::new(ops, overlay, hues, tables).map(Some)
    }

    pub fn gpu_pass(&mut self, params: &EditParams) -> std::result::Result<point::gpu::GpuPass, String> {
        if let Some(why) = point::gpu::refusal(params) {
            return Err(why.into());
        }
        self.sync_source(params);
        let ops = self.point_ops.render_ops(params, self.photo.as_shot_illuminant, Quality::Interactive);
        point::gpu::GpuPass::new(ops)
    }

    pub fn render(&mut self, params: &EditParams, size: RenderSize, quality: Quality) -> Rgba8 {
        self.sync_source(params);
        let ops = self.point_ops.render_ops(params, self.photo.as_shot_illuminant, quality);
        let (_, img, masks) = self.spatial(params, size);
        ops.render_masked(img, masks)
    }

    /// Renders for a screen showing `space` (sRGB unless set; give the pool's
    /// [`PointRenderer::set_display`] the same). Every [`render`](Self::render) follows it,
    /// at final quality too; exports have their own space ([`export_ops`](Self::export_ops)).
    /// The server never sets it: library renders are sRGB.
    pub fn set_display(&mut self, space: ColorSpace) {
        self.point_ops.set_display(space);
    }

    /// Final-quality point operations with output to `space`, for [`spatial`](Self::spatial)'s
    /// image (see [`crate::export`]).
    pub fn export_ops(&mut self, params: &EditParams, space: ColorSpace) -> PointOps {
        self.point_ops.export_ops(params, self.photo.as_shot_illuminant, space)
    }

    /// [`render`](Self::render), with clipping indicators painted on top.
    pub fn render_with_overlays(
        &mut self,
        params: &EditParams,
        size: RenderSize,
        quality: Quality,
        overlays: &Overlays,
    ) -> Rgba8 {
        self.sync_source(params);
        let mut img = self.render(params, size, quality);
        self.paint_overlays(params, size, &mut img, overlays);
        img
    }

    /// Paint clipping indicators (and the mask overlay) on a render of `params` within `size`.
    pub fn paint_overlays(&mut self, params: &EditParams, size: RenderSize, img: &mut Rgba8, overlays: &Overlays) {
        self.sync_source(params);
        if let Some(id) = overlays.mask.as_deref() {
            self.paint_mask_view(params, id, size, overlays.mask_view, img);
        }
        if let Some(view) = &overlays.tone_curve {
            self.paint_tone_curve_view(params, view, size, img);
        }
        if let Some(view) = &overlays.tone_range {
            self.paint_tone_range_view(params, view, size, img);
        }
        let (_, frame_height, _) = self.output_size(params, size);
        let region = self.output_region(params, size);
        let sensor = overlays.sensor.then(|| self.sensor_clip_mask(params, size));
        clipping::paint_region(img, overlays, sensor, region, frame_height);
    }

    /// The clipping overlays of `overlays` for the GPU to paint over its frame of
    /// `params` at `size` ([`paint_overlays`](Self::paint_overlays) paints them the same):
    /// `clipping::gpu_json`, none without any. Sensor clipping reads
    /// [`sensor_clip_plane`](Self::sensor_clip_plane).
    pub fn clipping_gpu(
        &mut self,
        params: &EditParams,
        size: RenderSize,
        overlays: &Overlays,
    ) -> Option<serde_json::Value> {
        if overlays.display.is_none() && !overlays.sensor {
            return None;
        }
        self.sync_source(params);
        let (frame_width, frame_height, _) = self.output_size(params, size);
        let region = self.output_region(params, size);
        Some(clipping::gpu_json(overlays, (region.x, region.y), (frame_width, frame_height), overlays.sensor))
    }

    /// [`sensor_clip_mask`](Self::sensor_clip_mask), one byte per pixel (1: clipped).
    pub fn sensor_clip_plane(&mut self, params: &EditParams, size: RenderSize) -> Vec<u8> {
        let mask = self.sensor_clip_mask(params, size);
        let (width, height) = (mask.width, mask.height);
        (0..height).flat_map(|y| (0..width).map(move |x| (x, y))).map(|(x, y)| u8::from(mask.get(x, y))).collect()
    }

    /// Output pixels that contain saturated photosites, from cache when possible.
    pub fn sensor_clip_mask(&mut self, params: &EditParams, size: RenderSize) -> &Mask {
        self.sync_source(params);
        let plan = self.plan(params, size);
        let (width, height) = plan.frame;
        // Builds the base and selects this size's slot, as for a render.
        self.spatial_image(params, size);
        let transform = self.transform(params);

        if plan.patch {
            let factor = Self::binning(plan.scale);
            let base = demosaic::base_size(&self.photo, factor);
            let gkey = GeometryKey {
                base_factor: factor,
                layer: 0,
                retouch: 0,
                transform: transform.clone(),
                width,
                height,
                region: plan.region,
            };
            if self.slots[0].sensor_clip.as_ref().map(|(k, _)| k) != Some(&gkey) {
                // The slot's geometry may come from cache, built from another patch.
                let bounds = geometry::source_bounds(base, &transform, width, height, plan.region);
                let layer = self.layer(params);
                self.ensure_patch(factor, bounds, layer.as_ref());
                let patch = self.patch.as_mut().expect("patch was just built");
                let src = patch
                    .sensor_clip
                    .get_or_insert_with(|| demosaic::clipped_photosites_region(&self.photo, factor, patch.at));
                let mask = geometry::apply_mask_region(src, patch.at, base, &transform, width, height, plan.region);
                self.slots[0].sensor_clip = Some((gkey, mask));
            }
            return &self.slots[0].sensor_clip.as_ref().expect("mask was just built").1;
        }

        let base_factor = self.base.as_ref().expect("base was just built").0;
        let gkey = GeometryKey { base_factor, layer: 0, retouch: 0, transform, width, height, region: plan.region };
        if self.sensor_clip.as_ref().map(|(f, _)| *f) != Some(base_factor) {
            self.sensor_clip = Some((base_factor, demosaic::clipped_photosites(&self.photo, base_factor)));
            for slot in &mut self.slots {
                slot.sensor_clip = None;
            }
        }
        let base_mask = &self.sensor_clip.as_ref().expect("mask was just built").1;
        let slot = &mut self.slots[0];
        if slot.sensor_clip.as_ref().map(|(k, _)| k) != Some(&gkey) {
            let mask = geometry::apply_mask(base_mask, &gkey.transform, width, height);
            slot.sensor_clip = Some((gkey, mask));
        }
        &slot.sensor_clip.as_ref().expect("mask was just built").1
    }

    /// The output of the spatial stages (geometry, diffuse, equalizer, glow, grain), from cache when possible.
    pub fn spatial_image(&mut self, params: &EditParams, size: RenderSize) -> &Image {
        self.sync_source(params);
        self.spatial(params, size).1
    }

    /// Whether [`spatial_image`](Self::spatial_image) would come from cache, i.e. a
    /// render would only re-run the point operations.
    pub fn is_spatial_cached(&self, params: &EditParams, size: RenderSize) -> bool {
        self.spatial_cache(params, size) == Some(true)
    }

    /// Whether the spatial image would come from cache, if not the planes over it that
    /// point modules' inputs make (masks feathered whole, a tone curve's statistics:
    /// they're made again from it when an earlier point module changes, cheaply next
    /// to a render on the CPU). Its id ([`spatial_ids`](Self::spatial_ids)) then stays.
    pub fn is_spatial_image_cached(&self, params: &EditParams, size: RenderSize) -> bool {
        self.spatial_cache(params, size).is_some()
    }

    /// [`spatial_image_id`](Self::spatial_image_id), with the id of the image alone,
    /// which changes when it does and not when only its planes do.
    pub fn spatial_ids(&mut self, params: &EditParams, size: RenderSize) -> (u64, u64, &Image) {
        self.sync_source(params);
        self.spatial(params, size);
        let (img, _) = self.output();
        (self.slots[0].id, self.slots[0].image_id, img)
    }

    /// Whether a render's geometry and drawn masks are cached, and every detail step it
    /// would compute could run on a GPU ([`next_detail_job`](Self::next_detail_job) with
    /// `gpu`: no grain, no streak or motion glow). Dragging such a step's slider then
    /// renders full size: its steps on the GPU, then the point operations there.
    pub fn is_detail_offloadable(&self, params: &EditParams, size: RenderSize) -> bool {
        let Some((_, plan, _)) = self.cached_geometry(params, size) else { return false };
        plan.steps.iter().all(|s| {
            !s.active
                || match s.op {
                    DetailOp::Diffuse { .. } | DetailOp::Equalizer { .. } => true,
                    DetailOp::Glow { params, scale } => GlowOp::new(&params, scale).gpu_supported(),
                    DetailOp::Grain { .. } => true,
                }
        })
    }

    /// The slot of a render whose geometry and drawn masks are cached, its plan and its
    /// geometry's key.
    fn cached_geometry(&self, params: &EditParams, size: RenderSize) -> Option<(&Slot, Plan, GeometryKey)> {
        if self.source_changes(params) {
            return None;
        }
        let plan = self.plan(params, size);
        let base_factor = self.plan_factor(&plan)?;
        let (width, height) = plan.frame;
        let retouch = retouch::key(&retouch::stamps(params));
        let layer = Layer::key_of(self.layer(params).as_ref());
        let gkey = GeometryKey {
            base_factor,
            layer,
            retouch,
            transform: self.transform(params),
            width,
            height,
            region: plan.padded,
        };
        let slot = self.slots.iter().find(|s| s.frame == plan.frame && s.region == plan.region)?;
        if slot.geometry.as_ref().map(|(k, _)| k) != Some(&gkey) {
            return None;
        }
        let masks = slot.masks.as_ref().map(|m| &m.key);
        if masks.map_or(!plan.drawn.is_empty(), |k| k.geometry != gkey || k.drawn != plan.drawn) {
            return None;
        }
        Some((slot, plan, gkey))
    }

    /// `None` when the spatial image isn't cached, else whether its planes are.
    fn spatial_cache(&self, params: &EditParams, size: RenderSize) -> Option<bool> {
        let (slot, plan, gkey) = self.cached_geometry(params, size)?;
        if plan.has_detail()
            && !slot.detail.as_ref().is_some_and(|d| d.key.geometry == gkey && d.key.steps == plan.steps)
        {
            return None;
        }
        Some(slot.point_masks.as_ref().map(|(k, _)| k) == point_masks_key(params, &plan, gkey).as_ref())
    }

    /// [`spatial_image`](Self::spatial_image), with an id that changes whenever the
    /// image does (so copies of it elsewhere can tell when they are stale).
    pub fn spatial_image_id(&mut self, params: &EditParams, size: RenderSize) -> (u64, &Image) {
        self.sync_source(params);
        let (id, img, _) = self.spatial(params, size);
        (id, img)
    }

    /// [`spatial_image_id`](Self::spatial_image_id), with the drawn planes of the
    /// enabled instances' masks over its pixels (by instance id): what the point
    /// operations read. The id changes whenever either does.
    pub fn spatial(&mut self, params: &EditParams, size: RenderSize) -> (u64, &Image, &[MaskPlane]) {
        self.sync_source(params);
        let (plan, gkey, inner) = self.ensure_detail(params, size);
        let pkey = point_masks_key(params, &plan, gkey);
        let mut planes_changed = false;
        if self.slots[0].point_masks.as_ref().map(|(k, _)| k) != pkey.as_ref() {
            self.slots[0].point_masks = None;
            if let Some(key) = pkey {
                // Masks measured elsewhere are used (and dropped), the rest measured here.
                let mut measured = std::mem::take(&mut self.measured);
                let planes = self.point_masks(&key, &plan, inner, params, &mut measured, false);
                self.measured = measured;
                let planes = planes.expect("every mask is measured");
                self.slots[0].point_masks = Some((key, planes));
            }
            planes_changed = true;
        }
        if planes_changed {
            self.last_id = next_spatial_id();
            self.slots[0].id = self.last_id;
        }
        let (img, masks) = self.output();
        (self.slots[0].id, img, masks)
    }

    /// Make the most recent slot the one for `params` at `size`, with its geometry stage,
    /// drawn mask planes and detail steps built (the slot's ids change if any was): the
    /// plan, the geometry key and the region within the padded render.
    fn ensure_detail(&mut self, params: &EditParams, size: RenderSize) -> (Plan, GeometryKey, Region) {
        let (plan, gkey, inner, mut changed) = self.prepare_slot(params, size);
        let offloaded = &mut self.offloaded;
        let slot = &mut self.slots[0];
        if !plan.has_detail() {
            changed |= slot.detail.take().is_some();
        } else {
            let dkey = DetailKey { geometry: gkey.clone(), steps: plan.steps.clone() };
            if slot.detail.as_ref().map(|d| &d.key) != Some(&dkey) {
                let guide = &slot.geometry.as_ref().expect("geometry was just built").1;
                let drawn = slot.masks.as_ref().expect("masks were just built");
                let keys: Vec<u64> = (0..plan.steps.len()).map(|i| step_key(&gkey, &plan, i)).collect();
                let kept = &self.kept_steps;
                let start = kept_start(&plan.steps, &keys, kept);
                let img = match start {
                    Some(i) => kept.iter().find(|(k, _)| *k == keys[i]).expect("kept").1.clone(),
                    None => guide.clone(),
                };
                // Steps computed elsewhere are used (and dropped), kept ones copied, the
                // rest computed here.
                let offload = |i: usize, input: Image, _: Option<&[f32]>| {
                    if let Some(at) = offloaded.iter().position(|(k, _)| *k == keys[i]) {
                        return Offload::Done(offloaded.remove(at).1.into_output(input));
                    }
                    match kept.iter().find(|(k, _)| *k == keys[i]) {
                        Some((_, out)) => Offload::Done(out.clone()),
                        None => Offload::Here(input),
                    }
                };
                let last = plan.steps.iter().rposition(|s| s.active);
                let keep_steps = self.keep_steps;
                let mut fresh = Vec::new();
                let keep = |i: usize, out: &Image| {
                    if keep_steps && Some(i) != last && !kept.iter().any(|(k, _)| *k == keys[i]) {
                        fresh.push((keys[i], out.clone()));
                    }
                };
                let from = start.map_or(0, |i| i + 1);
                let pass = detail_pass(img, &dkey.steps, &plan, drawn, guide, inner, from, offload, keep)
                    .expect("every step is computed");
                if keep_steps {
                    let mut kept = std::mem::take(&mut self.kept_steps);
                    kept.retain(|(k, _)| keys[..last.unwrap_or(0)].contains(k));
                    kept.extend(fresh);
                    self.kept_steps = kept;
                }
                let img = pass.image;
                let (padded, image) = if plan.padded != plan.region {
                    let image = img.crop(inner);
                    (Some(img), image)
                } else {
                    (None, img)
                };
                slot.detail =
                    Some(Detail { key: dkey, padded, image, step_masks: pass.step_masks, sources: pass.sources });
                changed = true;
            }
        }
        if changed {
            self.last_id = next_spatial_id();
            self.slots[0].id = self.last_id;
            self.slots[0].image_id = self.last_id;
        }
        (plan, gkey, inner)
    }

    /// Make the most recent slot the one for `params` at `size`, with its geometry stage
    /// and drawn mask planes built: the plan, the geometry key, the region within the
    /// padded render, and whether anything was rebuilt (the slot's id then changes).
    fn prepare_slot(&mut self, params: &EditParams, size: RenderSize) -> (Plan, GeometryKey, Region, bool) {
        let plan = self.plan(params, size);
        let layer = self.layer(params);
        let base_factor = if plan.patch {
            Self::binning(plan.scale)
        } else {
            self.ensure_base(Self::binning(plan.scale), layer.as_ref())
        };
        let (width, height) = plan.frame;
        let stamps = retouch::stamps(params);
        let retouch = retouch::key(&stamps);
        let gkey = GeometryKey {
            base_factor,
            layer: Layer::key_of(layer.as_ref()),
            retouch,
            transform: self.transform(params),
            width,
            height,
            region: plan.padded,
        };

        // Pick (or create) the cache slot for this output size, and make it the most recent.
        let slot = match self.slots.iter().position(|s| s.frame == plan.frame && s.region == plan.region) {
            Some(i) => self.slots.remove(i),
            None => {
                self.last_id = next_spatial_id();
                Slot {
                    frame: plan.frame,
                    region: plan.region,
                    id: self.last_id,
                    image_id: self.last_id,
                    geometry: None,
                    masks: None,
                    detail: None,
                    point_masks: None,
                    sensor_clip: None,
                }
            }
        };
        self.slots.insert(0, slot);
        self.slots.truncate(MAX_SLOTS);
        let mut changed = false;

        // Regions whose padding covers the same pixels (a wide glow develops the whole
        // frame for each): the stages another region's slot made over them are moved
        // here rather than made again. Kept in each slot, three full-size copies were too
        // much for the browser's memory.
        if self.slots[0].geometry.as_ref().map(|(k, _)| k) != Some(&gkey)
            && let Some(at) = self.slots[1..].iter().position(|s| s.geometry.as_ref().is_some_and(|(k, _)| *k == gkey))
        {
            let (r, p) = (plan.region, plan.padded);
            let inner = Region { x: r.x - p.x, y: r.y - p.y, ..r };
            let donor = &mut self.slots[at + 1];
            let geometry = donor.geometry.take();
            let masks = donor.masks.take().map(|m| {
                let cropped = if inner == Region::full(p.width, p.height) {
                    m.planes.clone()
                } else {
                    m.planes.iter().map(|q| q.crop(p.width, inner)).collect()
                };
                DrawnMasks { cropped, ..m }
            });
            // Its masks over the region can't be cropped again from what's kept: made again.
            let detail = donor.detail.take().filter(|d| d.step_masks.is_empty()).and_then(|d| {
                let image = d.padded.as_ref()?.crop(inner);
                Some(Detail { image, ..d })
            });
            donor.point_masks = None;
            donor.sensor_clip = None;
            let slot = &mut self.slots[0];
            (slot.geometry, slot.masks, slot.detail) = (geometry, masks, detail);
            changed = true;
        }

        if self.slots[0].geometry.as_ref().map(|(k, _)| k) != Some(&gkey) {
            let slot = &mut self.slots[0];
            slot.detail = None;
            slot.masks = None;
            slot.geometry = None; // free before allocating
            let img = self.geometry_stage(&gkey, plan.patch, &stamps, layer.as_ref());
            self.slots[0].geometry = Some((gkey.clone(), img));
            changed = true;
        }

        // The region within the padded render.
        let (r, p) = (plan.region, plan.padded);
        let inner = Region { x: r.x - p.x, y: r.y - p.y, ..r };

        let mkey = MasksKey { geometry: gkey.clone(), drawn: plan.drawn.clone() };
        if self.slots[0].masks.as_ref().map(|m| &m.key) != Some(&mkey) {
            // Planes whose shapes didn't change are kept (one mask is edited at a time).
            let old = self.slots[0].masks.take().filter(|m| m.key.geometry == gkey);
            let unchanged = |id: &str, drawn: &Drawn| {
                old.as_ref().is_some_and(|m| m.key.drawn.iter().any(|(i, d)| i == id && d == drawn))
            };
            let reuse = |id: &str, drawn: &Drawn| {
                let m = old.as_ref().filter(|_| unchanged(id, drawn))?;
                Some(m.planes.iter().find(|q| q.id == id)?.alpha.clone())
            };
            let reuse_parts =
                |id: &str, drawn: &Drawn| old.as_ref().filter(|_| unchanged(id, drawn))?.raster(id).cloned();
            let guide = &self.slots[0].geometry.as_ref().expect("geometry was just built").1;
            let mut planes = Vec::new();
            let mut rasters = Vec::new();
            for (id, drawn) in &mkey.drawn {
                if drawn.has_raster() {
                    let parts = reuse_parts(id, drawn).unwrap_or_else(|| {
                        RasterParts::new(drawn, |d| self.unfeathered_plane(d, &plan, &gkey.transform))
                    });
                    rasters.push((id.clone(), parts));
                } else {
                    let alpha =
                        reuse(id, drawn).unwrap_or_else(|| self.drawn_plane(drawn, &plan, &gkey.transform, guide));
                    planes.push(MaskPlane { id: id.clone(), alpha });
                }
            }
            let cropped = if inner == Region::full(p.width, p.height) {
                planes.clone()
            } else {
                planes.iter().map(|m| m.crop(p.width, inner)).collect()
            };
            // Masked detail steps read them, but their key holds their drawn parts:
            // the detail stage only runs again if those changed.
            self.slots[0].masks = Some(DrawnMasks { key: mkey, planes, cropped, rasters });
            changed = true;
        }
        if changed {
            self.last_id = next_spatial_id();
            self.slots[0].id = self.last_id;
            self.slots[0].image_id = self.last_id;
        }
        (plan, gkey, inner, changed)
    }

    /// The next diffuse step a render of `params` at `size` would compute, for the caller
    /// to compute instead (and hand back with [`provide_diffuse`](Self::provide_diffuse)):
    /// the browser diffuses its three channels on separate workers. `None` when the
    /// spatial stages are cached or every diffuse step has been provided. Steps are given
    /// in order: each one's input is the output of those before it.
    pub fn next_diffuse_job(&mut self, params: &EditParams, size: RenderSize) -> Option<DiffuseJob> {
        match self.next_detail_job(params, size, false)? {
            DetailJob::Diffuse(job) => Some(job),
            _ => unreachable!("only diffuse steps without a GPU"),
        }
    }

    /// The next detail step a render of `params` at `size` would compute, for the caller
    /// to compute instead (and hand back with the matching `provide_*`): diffuse steps,
    /// and with `gpu` the contrast equalizer's and round glows too (roadmap 2.8, the GPU
    /// takes them). `None` when the spatial stages are cached or every such step has been
    /// provided. Steps are given in order: each one's input is the output of those before
    /// it, so the caller provides each before asking for the next.
    pub fn next_detail_job(&mut self, params: &EditParams, size: RenderSize, gpu: bool) -> Option<DetailJob> {
        self.sync_source(params);
        let plan = self.plan(params, size);
        let offloadable = |op: &DetailOp| match *op {
            DetailOp::Diffuse { .. } => true,
            DetailOp::Equalizer { .. } => gpu,
            DetailOp::Glow { params, scale } => gpu && GlowOp::new(&params, scale).gpu_supported(),
            DetailOp::Grain { .. } => gpu,
        };
        let last = plan.steps.iter().rposition(|s| s.active && offloadable(&s.op))?;
        if self.is_spatial_cached(params, size) {
            return None;
        }
        let (plan, gkey, inner, _) = self.prepare_slot(params, size);
        let keys: Vec<u64> = (0..plan.steps.len()).map(|i| step_key(&gkey, &plan, i)).collect();
        let kept = &self.kept_steps;
        let missing = (0..=last).find(|&i| {
            plan.steps[i].active
                && offloadable(&plan.steps[i].op)
                && !self.offloaded.iter().any(|(k, _)| *k == keys[i])
                && !kept.iter().any(|(k, _)| *k == keys[i])
        })?;
        let slot = &self.slots[0];
        let guide = &slot.geometry.as_ref().expect("geometry was just built").1;
        let drawn = slot.masks.as_ref().expect("masks were just built");
        let origin = (plan.padded.x, plan.padded.y);
        let step = &plan.steps[missing];
        let key = keys[missing];
        let mut job = None;
        // Run the steps before it (provided, kept, or computed here) to get its input.
        let steps = &plan.steps[..=missing];
        let start = kept_start(steps, &keys, kept);
        let img = match start {
            Some(i) => kept.iter().find(|(k, _)| *k == keys[i]).expect("kept").1.clone(),
            None => guide.clone(),
        };
        let offloaded = &self.offloaded;
        let keep_steps = self.keep_steps;
        let mut fresh = Vec::new();
        let keep = |i: usize, out: &Image| {
            if keep_steps && !kept.iter().any(|(k, _)| *k == keys[i]) {
                fresh.push((keys[i], out.clone()));
            }
        };
        let from = start.map_or(0, |i| i + 1);
        let offload = |i: usize, input: Image, source: Option<&[f32]>| {
            if i != missing {
                if let Some((_, o)) = offloaded.iter().find(|(k, _)| *k == keys[i]) {
                    return Offload::Done(o.output(input));
                }
                return match kept.iter().find(|(k, _)| *k == keys[i]) {
                    Some((_, out)) => Offload::Done(out.clone()),
                    None => Offload::Here(input),
                };
            }
            let input = &input;
            let (width, height) = (input.width, input.height);
            job = Some(match step.op {
                DetailOp::Diffuse { params, scale } => {
                    let planes = DiffuseOp::new(&params, scale).prepare(input, origin);
                    Ok(DetailJob::Diffuse(DiffuseJob { key, params, scale, width, height, planes }))
                }
                DetailOp::Equalizer { params, scale } => match equalizer::gpu(&params, scale, plan.frame) {
                    Some(gpu) => Ok(DetailJob::Equalizer(EqualizerJob {
                        key,
                        width,
                        height,
                        gpu,
                        values: equalizer::prepare(input),
                    })),
                    None => Err(input.clone()),
                },
                DetailOp::Glow { params, scale } => match GlowOp::new(&params, scale).gpu(input, origin, source) {
                    Some(job) => Ok(DetailJob::Glow(GlowStepJob { key, job })),
                    None => Err(input.clone()),
                },
                DetailOp::Grain { params, scale } => match GrainOp::new(&params, scale).gpu(input, origin) {
                    Some(job) => Ok(DetailJob::Grain(GrainStepJob { key, job: Box::new(job) })),
                    None => Err(input.clone()),
                },
            });
            Offload::Stop
        };
        detail_pass(img, steps, &plan, drawn, guide, inner, from, offload, keep);
        if !fresh.is_empty() {
            let mut kept = std::mem::take(&mut self.kept_steps);
            kept.retain(|(k, _)| keys.contains(k));
            kept.extend(fresh);
            self.kept_steps = kept;
        }
        match job? {
            Ok(job) => Some(job),
            // Nothing to do: its output is its input.
            Err(input) => {
                self.keep_offloaded(key, Offloaded::Image(input));
                self.next_detail_job(params, size, gpu)
            }
        }
    }

    fn keep_offloaded(&mut self, key: u64, output: Offloaded) {
        self.offloaded.retain(|(k, _)| *k != key);
        self.offloaded.push((key, output));
        if self.offloaded.len() > MAX_OFFLOADED {
            self.offloaded.remove(0);
        }
    }

    /// The diffused planes of [`next_diffuse_job`](Self::next_diffuse_job)'s `key`, for
    /// the next render to use.
    pub fn provide_diffuse(&mut self, key: u64, width: usize, height: usize, planes: &[Vec<f32>; 3]) {
        let mut img = Image::new(width, height);
        DiffuseOp::finish(&mut img, planes);
        self.keep_offloaded(key, Offloaded::Image(img));
    }

    /// An [`EqualizerJob`]'s values, equalized, for the next render to use.
    pub fn provide_equalizer(&mut self, key: u64, width: usize, height: usize, values: &[[f32; 4]]) {
        let mut img = Image::new(width, height);
        equalizer::finish(&mut img, values);
        self.keep_offloaded(key, Offloaded::Image(img));
    }

    /// A [`GlowStepJob`]'s patch (its `gpu.patch`, row by row), glowing, for the next
    /// render to use.
    pub fn provide_glow(&mut self, key: u64, patch: [usize; 4], values: Vec<Rgb>) {
        self.keep_offloaded(key, Offloaded::Patch(patch, values));
    }

    /// A [`GrainStepJob`]'s values, grainy (`width × height`), for the next render to use.
    pub fn provide_grain(&mut self, key: u64, width: usize, height: usize, values: Vec<Rgb>) {
        self.keep_offloaded(key, Offloaded::Image(Image { width, height, pixels: values }));
    }

    /// The next mask feathered whole a render of `params` would measure, for the GPU to
    /// measure instead ([`MaskJob`], handed back with [`provide_mask`](Self::provide_mask)):
    /// `None` when the spatial stages are cached, every such mask has been measured, or
    /// the GPU can't run the steps before it. Measuring one on the CPU runs the point
    /// modules before it over the whole render, on one thread, on every frame where one
    /// of them changes. Masks are given in order: provide each before asking for the next.
    /// Call [`next_detail_job`](Self::next_detail_job)'s first: this computes the detail
    /// steps left.
    pub fn next_mask_job(&mut self, params: &EditParams, size: RenderSize) -> Option<MaskJob> {
        if point::gpu::refusal(params).is_some() || self.is_spatial_cached(params, size) {
            return None;
        }
        // As `point_masks_key`'s.
        let whole = |m: &ModuleInstance| {
            m.enabled && m.module.kind() >= ModuleKind::Exposure && mask::active(m).is_some_and(|k| k.feathers_whole())
        };
        if !params.modules.iter().any(whole) {
            return None;
        }
        self.sync_source(params);
        let (plan, gkey, inner) = self.ensure_detail(params, size);
        let key = point_masks_key(params, &plan, gkey.clone())?;
        let mut measured = std::mem::take(&mut self.measured);
        let result = self.point_masks(&key, &plan, inner, params, &mut measured, true);
        self.measured = measured;
        let pending = match result {
            // Every mask was measured: the render uses these planes.
            Ok(planes) => {
                let used: Vec<u64> = (0..key.masks.len()).map(|n| mask_key(&key, n)).collect();
                self.measured.retain(|(k, _)| !used.contains(k));
                self.slots[0].point_masks = Some((key, planes));
                self.last_id = next_spatial_id();
                self.slots[0].id = self.last_id;
                return None;
            }
            Err(pending) => pending,
        };
        let (id, before, PointMask::Whole(m)) = &key.masks[pending.index] else {
            unreachable!("only masks feathered whole are pending");
        };
        let before = EditParams {
            version: params.version,
            modules: before.clone(),
            shapes: params.shapes.clone(),
            exposure_push: key.push,
        };
        let ops = self.point_ops.input_ops(&before, self.photo.as_shot_illuminant);
        let (mut json, tables) = MaskStage::parametric(m).gpu_json();
        // As `point_masks`: the drawn part, 1 without one.
        let drawn = pending.planes.iter().any(|q| &q.id == id);
        json["plane"] = if drawn { id.as_str().into() } else { serde_json::Value::Null };
        let overlay = serde_json::json!({ "kind": "mask", "mask": json });
        let input = point::gpu::GpuOverlay::new(ops, overlay, Vec::new(), tables).ok()?;
        let img = self.mask_job_image();
        Some(MaskJob {
            key: pending.key,
            image_key: image_key(&gkey, &plan),
            width: img.width,
            height: img.height,
            input,
            planes: pending.planes,
            guide: mask::feather_reads_guide(m.feather, m.edge_aware, plan.scale),
            guide_constants: mask::guide_constants(),
            mask: m.clone(),
            drawn: drawn.then(|| id.clone()),
        })
    }

    /// What the last [`MaskJob`]'s input is computed from: the detail steps' output over
    /// the padded region (or the geometry stage's, without any).
    pub fn mask_job_image(&self) -> &Image {
        let slot = &self.slots[0];
        match &slot.detail {
            Some(d) => d.padded.as_ref().unwrap_or(&d.image),
            None => &slot.geometry.as_ref().expect("geometry was built").1,
        }
    }

    /// A [`MaskJob`]'s mask, measured, for the next render to feather and use.
    pub fn provide_mask(&mut self, key: u64, measured: MeasuredMask) {
        self.measured.retain(|(k, _)| *k != key);
        self.measured.push((key, measured));
        if self.measured.len() > MAX_MEASURED {
            self.measured.remove(0);
        }
    }

    /// The most recent slot's spatial image and the planes the point operations read.
    fn output(&self) -> (&Image, &[MaskPlane]) {
        let slot = &self.slots[0];
        let img = match &slot.detail {
            Some(d) => &d.image,
            None => &slot.geometry.as_ref().expect("geometry was built").1,
        };
        let masks = match &slot.point_masks {
            Some((_, planes)) => planes,
            None => &slot.masks.as_ref().expect("masks were built").cropped,
        };
        (img, masks)
    }

    /// The masks of the point modules feathered whole and of the tone curves preserving
    /// detail (`key`), in pipeline order, each computed on its input (the padded spatial
    /// image through the point modules before it), the former feathered steered by it;
    /// with the other drawn planes, cropped to `inner`.
    /// The planes of `key` over `inner`. Masks feathered whole come from `measured` (by
    /// [`mask_key`]) when there: used up, or with `pending`, kept, and the first missing
    /// one is then given back instead of measured (with the planes made before it).
    fn point_masks(
        &mut self,
        key: &PointMasksKey,
        plan: &Plan,
        inner: Region,
        params: &EditParams,
        measured: &mut Vec<(u64, MeasuredMask)>,
        pending: bool,
    ) -> std::result::Result<Vec<MaskPlane>, PendingMask> {
        let slot = &self.slots[0];
        let img = match &slot.detail {
            Some(d) => d.padded.as_ref().unwrap_or(&d.image),
            None => &slot.geometry.as_ref().expect("geometry was built").1,
        };
        let drawn = slot.masks.as_ref().expect("masks were built");
        let guide = &slot.geometry.as_ref().expect("geometry was built").1;
        let mut planes = drawn.planes.clone();
        // The masks raster shapes read: the spatial steps', then the point modules' (in order).
        let mut sources: Vec<(String, SourceMask)> =
            slot.detail.as_ref().map(|d| d.sources.clone()).unwrap_or_default();
        // Planes already over `inner` (cropped below with the others).
        let mut over_inner = Vec::new();
        for (n, (id, before, m)) in key.masks.iter().enumerate() {
            let mut input_ops = || {
                let before = EditParams {
                    version: params.version,
                    modules: before.clone(),
                    shapes: params.shapes.clone(),
                    exposure_push: key.push,
                };
                self.point_ops.input_ops(&before, self.photo.as_shot_illuminant)
            };
            let m = match m {
                PointMask::Raster => {
                    // Each of its drawn planes with raster parts.
                    for (segment, parts) in drawn.rasters.iter().filter(|(s, _)| mask::is_segment_of(s, id)) {
                        let Some(d) = drawn.key.drawn.iter().find(|(i, _)| i == segment).map(|(_, d)| d) else {
                            continue;
                        };
                        let alpha = complete_raster(parts, d, &sources, guide, plan.scale);
                        planes.push(MaskPlane { id: segment.clone(), alpha });
                    }
                    continue;
                }
                PointMask::Source(None) => {
                    sources.push((id.clone(), None));
                    continue;
                }
                PointMask::Source(Some(m)) => {
                    // As the point pass applies it.
                    let plane = planes.iter().find(|q| &q.id == id).map(|q| q.alpha.as_slice());
                    let stage = MaskStage::new(m, plane.is_some());
                    let drawn_at = |k: usize| plane.map_or(if stage.drawn { 0.0 } else { 1.0 }, |q| q[k]);
                    let values = if m.feathers_whole() {
                        (0..img.width * img.height).map(|k| stage.finish(drawn_at(k))).collect()
                    } else {
                        let input = input_ops().adjust_image(img, &planes);
                        input.iter().enumerate().map(|(k, px)| stage.eval(*px, drawn_at(k))).collect()
                    };
                    sources.push((id.clone(), Some(values)));
                    continue;
                }
                PointMask::Whole(m) => {
                    let mkey = mask_key(key, n);
                    match measured.iter().position(|(k, _)| *k == mkey) {
                        Some(i) => {
                            let given = if pending { measured[i].1.clone() } else { measured.remove(i).1 };
                            let MeasuredMask { mut values, guide } = given;
                            let size = (img.width, img.height);
                            let reads = mask::feather_reads_guide(m.feather, m.edge_aware, plan.scale);
                            // Anything else is measured here.
                            if values.len() == size.0 * size.1 && (!reads || guide.len() == values.len()) {
                                mask::feather_with(&mut values, size, || guide, m.feather, m.edge_aware, plan.scale);
                                let plane = MaskPlane { id: id.clone(), alpha: values };
                                match planes.iter().position(|q| &q.id == id) {
                                    Some(i) => planes[i] = plane,
                                    None => planes.push(plane),
                                }
                                continue;
                            }
                        }
                        // The GPU measures masks that split only.
                        None if pending && m.splits() => return Err(PendingMask { key: mkey, index: n, planes }),
                        None => {}
                    }
                    m
                }
                PointMask::Tones(local) => {
                    // Its statistics read the input at samples only. The last planes made
                    // (no later mask reads them over the padded region) are made over
                    // `inner` and as far around as they read: the same values there, from
                    // fewer samples and pixels when the detail steps' margin is wide.
                    let (w, h) = (img.width, img.height);
                    let area = if n + 1 == key.masks.len() {
                        let reach = local.reach(plan.frame);
                        let (x0, y0) = (inner.x.saturating_sub(reach), inner.y.saturating_sub(reach));
                        let (x1, y1) =
                            ((inner.x + inner.width + reach).min(w), (inner.y + inner.height + reach).min(h));
                        Region { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
                    } else {
                        Region::full(w, h)
                    };
                    let (origin, size) = ((plan.padded.x + area.x, plan.padded.y + area.y), (area.width, area.height));
                    let Some(samples) = local.samples(origin, size, plan.frame) else { continue };
                    let at = |x: usize, y: usize| (area.y + y) * w + area.x + x;
                    let pick = |v: &[f32]| {
                        samples.rows.iter().flat_map(|&y| samples.cols.iter().map(move |&x| v[at(x, y)])).collect()
                    };
                    let sampled = Image {
                        width: samples.cols.len(),
                        height: samples.rows.len(),
                        pixels: samples
                            .rows
                            .iter()
                            .flat_map(|&y| samples.cols.iter().map(move |&x| img.pixels[at(x, y)]))
                            .collect(),
                    };
                    let sampled_planes: Vec<MaskPlane> =
                        planes.iter().map(|q| MaskPlane { id: q.id.clone(), alpha: pick(&q.alpha) }).collect();
                    let input = input_ops().adjust_image(&sampled, &sampled_planes);
                    let stats = local.stats(&samples, &input, origin, size);
                    for (id, alpha) in tone_curve::plane_ids(id).into_iter().zip(stats) {
                        let plane = MaskPlane { id, alpha };
                        if area == Region::full(w, h) {
                            planes.push(plane);
                        } else {
                            let within = Region { x: inner.x - area.x, y: inner.y - area.y, ..inner };
                            over_inner.push(plane.crop(area.width, within));
                        }
                    }
                    continue;
                }
            };
            let input = input_ops().adjust_image(img, &planes);
            let at = planes.iter().position(|q| &q.id == id);
            let mut values = Selection::new(m).eval_with(&input, id, &planes);
            let guide = Image { width: img.width, height: img.height, pixels: input };
            mask::feather(&mut values, &guide, m.feather, m.edge_aware, plan.scale);
            let plane = MaskPlane { id: id.clone(), alpha: values };
            match at {
                Some(i) => planes[i] = plane,
                None => planes.push(plane),
            }
        }
        let (w, h) = (img.width, img.height);
        let mut planes =
            if inner == Region::full(w, h) { planes } else { planes.iter().map(|q| q.crop(w, inner)).collect() };
        planes.extend(over_inner);
        Ok(planes)
    }

    /// A drawn mask over `plan`'s padded region: rasterised in the sensor frame at the
    /// render's scale, through the geometry, feathered (steered by `guide`, the
    /// geometry stage's output over the same pixels).
    fn drawn_plane(&self, drawn: &Drawn, plan: &Plan, transform: &geometry::Transform, guide: &Image) -> Vec<f32> {
        let mut plane = self.unfeathered_plane(drawn, plan, transform);
        mask::feather(&mut plane, guide, drawn.feather, drawn.edge_aware, plan.scale);
        plane
    }

    /// [`drawn_plane`](Self::drawn_plane) before feathering (and without raster shapes).
    fn unfeathered_plane(&self, drawn: &Drawn, plan: &Plan, transform: &geometry::Transform) -> Vec<f32> {
        let (width, height) = plan.frame;
        let frame = mask::raster_frame((self.photo.width, self.photo.height), plan.scale);
        let bounds = geometry::source_bounds(frame, transform, width, height, plan.padded);
        match mask::rasterize(drawn, frame, bounds, &self.maps.borrow()) {
            Some((at, alpha)) => geometry::apply_plane_region(&alpha, at, frame, transform, width, height, plan.padded),
            None => vec![0.0; plan.padded.width * plan.padded.height],
        }
    }

    /// Paint what `view` shows of instance `id`'s mask on `img`, a render of `params`
    /// within `size`: where it (or one of its ranges alone) applies, in yellow, or the
    /// values a range measures on the instance's input, in its slider's colours.
    fn paint_mask_view(&mut self, params: &EditParams, id: &str, size: RenderSize, view: MaskView, img: &mut Rgba8) {
        if let Some(kind) = view.part.map_kind() {
            self.paint_map_view(kind, params, id, size, view, img);
            return;
        }
        if view.part == MaskPart::Mask && !view.values {
            if let Some(values) = self.mask_values(params, id, size) {
                clipping::paint_mask(img, &values);
            }
            return;
        }
        let Some(input) = self.module_input(params, id, size) else { return };
        if view.values {
            let colors = mask::ValueColors::new();
            let paint: Vec<[u8; 3]> = match view.part {
                MaskPart::Mask | MaskPart::Luminance => input.iter().map(|c| colors.luminance(*c)).collect(),
                MaskPart::Saturation => input.iter().map(|c| colors.saturation(*c)).collect(),
                MaskPart::Hue => input.iter().map(|c| colors.hue(*c)).collect(),
                MaskPart::Red | MaskPart::Green | MaskPart::Blue => {
                    let i = view.part as usize - MaskPart::Red as usize;
                    input.iter().map(|c| colors.channel(*c, i)).collect()
                }
                MaskPart::Depth | MaskPart::Sky => unreachable!("painted by paint_map_view"),
            };
            clipping::paint_colors(img, &paint);
            return;
        }
        let Some(mask) = params.modules.iter().find(|m| m.id == id).and_then(|m| m.mask.as_ref()) else { return };
        if let Some(alone) = range_alone(mask, view) {
            let stage = MaskStage::new(&alone, false);
            clipping::paint_mask(img, &input.iter().map(|c| stage.eval(*c, 1.0)).collect::<Vec<_>>());
        }
    }

    /// [`paint_mask_view`](Self::paint_mask_view) of the photo's map of `kind`: the map
    /// in its colours (`values`), or where instance `id`'s range of it applies alone.
    /// Nothing without a map (or, for where it applies, without a range).
    fn paint_map_view(
        &mut self,
        kind: MapKind,
        params: &EditParams,
        id: &str,
        size: RenderSize,
        view: MaskView,
        img: &mut Rgba8,
    ) {
        let Some(map) = self.map(kind) else { return };
        let values = view.values;
        let range = params.modules.iter().find(|m| m.id == id).and_then(|m| {
            let alone = range_alone(m.mask.as_ref()?, view)?;
            alone.map_ranges(kind).next()
        });
        if !values && range.is_none() {
            return;
        }
        let plan = self.plan(params, size);
        let transform = self.transform(params);
        let (width, height) = plan.frame;
        let frame = mask::raster_frame((self.photo.width, self.photo.height), plan.scale);
        let bounds = geometry::source_bounds(frame, &transform, width, height, plan.padded);
        let Some((at, raster)) = mask::map_raster(&map, frame, bounds) else { return };
        let plane = geometry::apply_plane_region(&raster, at, frame, &transform, width, height, plan.padded);
        let (r, p) = (plan.region, plan.padded);
        let inner = Region { x: r.x - p.x, y: r.y - p.y, ..r };
        let plane = MaskPlane { id: String::new(), alpha: plane }.crop(p.width, inner).alpha;
        if plane.len() != img.width * img.height {
            return;
        }
        match range {
            Some(range) if !values => {
                let alpha: Vec<f32> = plane.iter().map(|d| maps::range_alpha(range, *d)).collect();
                clipping::paint_mask(img, &alpha);
            }
            _ => clipping::paint_colors(img, &plane.iter().map(|d| kind.color(*d)).collect::<Vec<_>>()),
        }
    }

    /// The input of instance `id` (of a maskable kind) over a render of `params` within
    /// `size`: for a point module, the spatial image through the point modules before
    /// it; for a spatial one, the spatial image (approximately its input).
    fn module_input(&mut self, params: &EditParams, id: &str, size: RenderSize) -> Option<Rc<[Rgb]>> {
        let at = params.modules.iter().position(|m| m.id == id)?;
        let kind = params.modules[at].module.kind();
        if !kind.maskable() {
            return None;
        }
        if kind == ModuleKind::MultipleExposure {
            return Some(self.on_base(params, size)?.input.clone().into());
        }
        let as_shot = self.photo.as_shot_illuminant;
        let (spatial, ..) = self.spatial(params, size);
        // A spatial module reads the spatial image: no point module before it counts.
        let before = EditParams {
            version: params.version,
            modules: if kind < ModuleKind::Exposure { Vec::new() } else { params.modules[..at].to_vec() },
            shapes: params.shapes.clone(),
            exposure_push: params.exposure_push,
        };
        let key = InputKey { spatial, point: kind >= ModuleKind::Exposure, before };
        if let Some((known, input)) = &self.input
            && *known == key
        {
            return Some(input.clone());
        }
        let input: Rc<[Rgb]> = if key.point {
            let ops = self.point_ops.input_ops(&key.before, as_shot);
            let (img, masks) = self.output();
            ops.adjust_image(img, masks).into()
        } else {
            self.output().0.pixels.as_slice().into()
        };
        self.input = Some((key, input.clone()));
        Some(input)
    }

    /// The mask of instance `id` over a render of `params` within `size`, 0 … 1 per
    /// pixel, as the instance applies it (measured on its input). `None` unless the
    /// instance is enabled with a mask (one that selects everything gives all 1s).
    pub fn mask_values(&mut self, params: &EditParams, id: &str, size: RenderSize) -> Option<Vec<f32>> {
        self.sync_source(params);
        let at = params.modules.iter().position(|m| m.id == id)?;
        let instance = &params.modules[at];
        if !instance.enabled || !instance.module.kind().maskable() {
            return None;
        }
        let Some(m) = mask::active(instance).cloned() else {
            instance.mask.as_ref()?;
            let r = self.output_region(params, size);
            return Some(vec![1.0; r.width * r.height]);
        };
        let kind = instance.module.kind();
        if kind == ModuleKind::MultipleExposure {
            return self.on_base(params, size)?.mask.clone();
        }
        let drawn = Drawn::of(params, &m).is_some();
        let stage = MaskStage::new(&m, drawn);
        if kind >= ModuleKind::Exposure {
            // A point module's input: the point modules before it.
            let input = self.module_input(params, id, size)?;
            let masks = self.output().1;
            let plane = masks.iter().find(|q| q.id == id);
            let drawn = |k: usize| if stage.drawn { plane.map_or(0.0, |q| q.alpha[k]) } else { 1.0 };
            return Some(input.iter().enumerate().map(|(k, px)| stage.eval(*px, drawn(k))).collect());
        }
        self.spatial(params, size);
        let (img, masks) = self.output();
        // Kept by the detail stage, when the step is active.
        let slot = &self.slots[0];
        if let Some(values) = slot.detail.as_ref().and_then(|d| d.step_masks.iter().find(|q| q.id == id)) {
            return Some(values.alpha.clone());
        }
        // The step is inactive (it would change nothing): measured on the spatial image.
        // A mask feathered whole shows unfeathered there.
        if m.feathers_whole() {
            let values = Selection::new(&m).eval_with(&img.pixels, id, masks);
            return Some(values.into_iter().map(|a| stage.finish(a)).collect());
        }
        let plane = masks.iter().find(|q| q.id == id);
        Some(img.pixels.iter().enumerate().map(|(k, px)| stage.eval(*px, plane.map_or(1.0, |q| q.alpha[k]))).collect())
    }

    /// What instance `id`'s mask ranges measure on its input over a render of `params`
    /// within `size` (the values its "show the module input" views paint), per pixel:
    /// luminance (EV relative to middle grey), saturation, hue (degrees), red, green and
    /// blue (EV), and the mask as the instance applies it (NaN without one). `None` unless
    /// the instance is of a maskable kind.
    pub fn mask_measures(&mut self, params: &EditParams, id: &str, size: RenderSize) -> Option<Vec<[f32; 7]>> {
        self.sync_source(params);
        let input = self.module_input(params, id, size)?;
        let mask = self.mask_values(params, id, size);
        let stage = MaskStage::parametric(&params::Mask::default());
        let ev = |v: f32| (v.max(1e-9) / crate::color::MIDDLE_GREY).log2();
        let measures = input.iter().enumerate().map(|(k, c)| {
            let (s, h) = stage.saturation_hue(*c);
            let m = mask.as_ref().map_or(f32::NAN, |m| m[k]);
            [ev(crate::color::luminance(*c)), s, h, ev(c[0]), ev(c[1]), ev(c[2]), m]
        });
        Some(measures.collect())
    }

    /// Multiple exposure's input over a render of `params` within `size` (this photo's
    /// base without the other one, through the geometry) and its mask there, made on the
    /// base as the layer applies it (`ops::multiple_exposure::LayerMask`). For the views
    /// of the mask and its ranges: the render doesn't need them. `None` without an enabled
    /// multiple exposure.
    pub(crate) fn on_base(&mut self, params: &EditParams, size: RenderSize) -> Option<Rc<OnBase>> {
        use std::hash::{Hash, Hasher};
        let instance = params.modules.iter().find(|m| m.enabled && m.module.kind() == ModuleKind::MultipleExposure)?;
        let layer_mask = LayerMask::of(params, instance);
        self.spatial(params, size);
        let plan = self.plan(params, size);
        let factor = match (plan.patch, &self.base) {
            (false, Some((f, _))) => *f,
            _ => Self::binning(plan.scale),
        };
        let transform = self.transform(params);
        let frame = demosaic::base_size(&self.photo, factor);
        let (width, height) = plan.frame;
        let bounds = if plan.patch {
            geometry::source_bounds(frame, &transform, width, height, plan.region)
        } else {
            Region::full(frame.0, frame.1)
        };
        let mut h = std::collections::hash_map::DefaultHasher::new();
        format!("{:p} {factor} {bounds:?} {transform:?} {:?} {:?}", Rc::as_ptr(&self.photo), plan.frame, plan.region)
            .hash(&mut h);
        serde_json::to_string(&layer_mask.as_ref().map(|m| (&m.mask, &m.drawn))).unwrap_or_default().hash(&mut h);
        let key = h.finish();
        if let Some((k, v)) = &self.on_base
            && *k == key
        {
            return Some(Rc::clone(v));
        }
        let base = demosaic::develop_base_region(&self.photo, factor, bounds);
        let input = geometry::apply_region(&base, bounds, frame, &transform, width, height, plan.region).pixels;
        let mask = layer_mask.map(|m| {
            let values = m.values(&self.photo, factor, bounds, Some(&base));
            geometry::apply_plane_region(&values, bounds, frame, &transform, width, height, plan.region)
        });
        let v = Rc::new(OnBase { input, mask });
        self.on_base = Some((key, Rc::clone(&v)));
        Some(v)
    }

    /// Run the geometry stage for `key`, from the whole base or from a patch, retouched
    /// with `stamps` (whose key `key` has).
    fn geometry_stage(&mut self, key: &GeometryKey, patch: bool, stamps: &[Stamp], layer: Option<&Layer>) -> Image {
        let scale = 1.0 / key.base_factor as f32;
        if !patch {
            let (factor, base) = self.base.as_mut().expect("base was just built");
            let frame = (base.width, base.height);
            self.base_retouch.update(
                base,
                Region::full(frame.0, frame.1),
                frame,
                stamps,
                key.retouch,
                1.0 / *factor as f32,
            );
            return geometry::apply(base, &key.transform, key.width, key.height);
        }
        let base = demosaic::base_size(&self.photo, key.base_factor);
        let bounds = geometry::source_bounds(base, &key.transform, key.width, key.height, key.region);
        // With what the spots changing those pixels read.
        let bounds = retouch::needed(stamps, base, scale, bounds);
        self.ensure_patch(key.base_factor, bounds, layer);
        let patch = self.patch.as_mut().expect("patch was just built");
        patch.retouch.update(&mut patch.image, patch.at, base, stamps, key.retouch, scale);
        geometry::apply_region(&patch.image, patch.at, base, &key.transform, key.width, key.height, key.region)
    }

    /// Make sure the patch covers `bounds` of the base image for `factor`.
    fn ensure_patch(&mut self, factor: usize, bounds: Region, layer: Option<&Layer>) {
        let key = Layer::key_of(layer);
        if self.patch.as_ref().is_some_and(|p| p.factor == factor && p.layer == key && p.at.contains(&bounds)) {
            return;
        }
        self.patch = None; // free before allocating
        // With room around, so that panning a little doesn't develop it again.
        let (width, height) = demosaic::base_size(&self.photo, factor);
        let at = bounds.padded(bounds.width.max(bounds.height) / PATCH_MARGIN, width, height);
        let image = self.develop_base(factor, at, layer);
        self.patch = Some(Patch { factor, at, layer: key, image, retouch: Retouched::default(), sensor_clip: None });
    }

    /// Pixels `at` of the base image for `factor`, with `layer` blended in.
    fn develop_base(&self, factor: usize, at: Region, layer: Option<&Layer>) -> Image {
        let mut image = demosaic::develop_base_region(&self.photo, factor, at);
        if let Some(layer) = layer {
            layer.apply(&mut image, &self.photo, factor, at);
        }
        image
    }

    /// Binning factor for a render at `scale`: as much as possible while keeping the
    /// base at least as large as the output.
    fn binning(scale: f32) -> usize {
        ((1.0 / scale).floor() as usize).clamp(1, 64)
    }

    /// The factor of the cached base, if [`ensure_base`](Self::ensure_base) would keep it.
    fn base_factor_for(&self, scale: f32) -> Option<usize> {
        let factor = Self::binning(scale);
        self.base.as_ref().map(|(f, _)| *f).filter(|&f| f <= factor && factor <= f * 4)
    }

    /// Filmic auto-tune on the current image (after crop and the adjustments that
    /// precede filmic), placing white and black as `mode` says. Returns
    /// `(white_exposure, black_exposure)`, or `None` without an enabled filmic instance
    /// or anything to measure.
    pub fn auto_tune_filmic(
        &mut self,
        params: &EditParams,
        size: RenderSize,
        mode: filmic::AutoTune,
    ) -> Option<(f32, f32)> {
        self.sync_source(params);
        let scaling = params.get::<Filmic>()?.dynamic_range_scaling;
        let ops = self.point_ops.ops(params, self.photo.as_shot_illuminant, None);
        let (_, img, masks) = self.spatial(params, size);
        filmic::auto_tune(ops.adjust_image(img, masks).into_iter(), scaling, mode)
    }

    /// Estimate the scene's light on the input of colour calibration instance `id` (the
    /// image after the modules before it), as Ansel's auto-detection does. Returns its
    /// xy chromaticity, or `None` without such an instance or anything to measure.
    pub fn detect_illuminant(
        &mut self,
        params: &EditParams,
        id: &str,
        size: RenderSize,
        method: Detection,
    ) -> Option<[f32; 2]> {
        self.sync_source(params);
        let at = params.modules.iter().position(|m| m.id == id && m.module.kind() == ModuleKind::ColorCalibration)?;
        let before = EditParams {
            version: params.version,
            modules: params.modules[..at].to_vec(),
            shapes: params.shapes.clone(),
            exposure_push: params.exposure_push,
        };
        let ops = self.point_ops.ops(&before, self.photo.as_shot_illuminant, None);
        // The spatial modules all come before calibration: same image, from cache.
        let (_, img, masks) = self.spatial(params, size);
        let input = Image { width: img.width, height: img.height, pixels: ops.adjust_image(img, masks) };
        calibration::detect_illuminant(&input, |px| px, method)
    }

    /// Paint what tone curve instance `view.id` reads on its input over `img`, a render
    /// of `params` within `size` (see [`tone_curve::view_colors`]).
    fn paint_tone_curve_view(
        &mut self,
        params: &EditParams,
        view: &clipping::ToneCurveView,
        size: RenderSize,
        img: &mut Rgba8,
    ) {
        let Some(instance) = params.modules.iter().find(|m| m.id == view.id) else { return };
        let Some(p) = <params::ToneCurve as params::ModuleParams>::get(&instance.module).cloned() else { return };
        let Some(input) = self.module_input(params, &view.id, size) else { return };
        let mask = self.tone_mask(&p, &view.id, &input);
        if input.len() == img.width * img.height {
            clipping::paint_colors(
                img,
                &tone_curve::view_colors(&p, &input, mask.as_deref(), view.channel.unwrap_or(0), view.node),
            );
        }
    }

    /// Paint where one range of colour balance instance `view.id` applies on `img`, a
    /// render of `params` within `size`: the range's weight on the instance's input.
    fn paint_tone_range_view(
        &mut self,
        params: &EditParams,
        view: &clipping::ToneRangeView,
        size: RenderSize,
        img: &mut Rgba8,
    ) {
        let Some(instance) = params.modules.iter().find(|m| m.id == view.id) else { return };
        let Some(p) = <params::ColorBalance as params::ModuleParams>::get(&instance.module).cloned() else { return };
        let Some(input) = self.module_input(params, &view.id, size) else { return };
        if input.len() == img.width * img.height {
            let range = view.range.min(2);
            let weights: Vec<f32> =
                input.iter().map(|c| color_balance::range_weights(&p, crate::color::luminance(*c))[range]).collect();
            clipping::paint_mask(img, &weights);
        }
    }

    /// What tone curve instance `id` reads on its input (the image after the modules
    /// before it, over a render of `params` within `size`), and the range of its nodes
    /// that fits it. `None` without such an instance or anything to measure.
    pub fn tone_curve_input(&mut self, params: &EditParams, id: &str, size: RenderSize) -> Option<InputHistogram> {
        self.sync_source(params);
        let instance = params.modules.iter().find(|m| m.id == id)?;
        let p = <params::ToneCurve as params::ModuleParams>::get(&instance.module)?.clone();
        let input = self.module_input(params, id, size)?;
        let mask = self.tone_mask(&p, id, &input);
        tone_curve::measure(&p, &input, mask.as_deref())
    }

    /// The mask tone curve instance `id` (`p`) reads when it preserves detail, over its
    /// `input` in the last render (with its statistics from there).
    fn tone_mask(&self, p: &params::ToneCurve, id: &str, input: &[Rgb]) -> Option<Vec<f32>> {
        let local = Local::of(p)?;
        let masks = self.output().1;
        let plane = |id: &str| masks.iter().find(|q| q.id == id).map(|q| q.alpha.as_slice());
        let [mean, var] = tone_curve::plane_ids(id);
        let stats = plane(&mean).zip(plane(&var)).map(|(m, v)| [m, v]);
        Some(local.mask(input, stats))
    }

    /// Make sure a base image suitable for `factor` is cached; returns its actual factor.
    fn ensure_base(&mut self, factor: usize, layer: Option<&Layer>) -> usize {
        let key = Layer::key_of(layer);
        match &self.base {
            Some((f, _)) if *f <= factor && factor <= *f * 4 && self.base_layer == key => *f,
            Some((f, _)) if *f <= factor && factor <= *f * 4 => {
                // Another blend: the same base again, without dropping the other caches
                // (their keys tell them apart).
                let f = *f;
                self.base = None;
                self.base_retouch = Retouched::default();
                let (width, height) = demosaic::base_size(&self.photo, f);
                self.base = Some((f, self.develop_base(f, Region::full(width, height), layer)));
                self.base_layer = key;
                f
            }
            _ => {
                self.release_cache(); // free the old one before allocating the new one
                let (width, height) = demosaic::base_size(&self.photo, factor);
                self.base = Some((factor, self.develop_base(factor, Region::full(width, height), layer)));
                self.base_layer = key;
                factor
            }
        }
    }
}

/// `region` within a `width × height` image, at least one pixel; all of it without one.
fn clip_region(region: Option<Region>, width: usize, height: usize) -> Region {
    let Some(r) = region else { return Region::full(width, height) };
    let mut r = r.clipped(width, height);
    if r.width == 0 {
        r = Region { x: r.x.min(width - 1), width: 1, ..r };
    }
    if r.height == 0 {
        r = Region { y: r.y.min(height - 1), height: 1, ..r };
    }
    r
}

/// The part of `mask` that `view` shows alone (a range or a map's range, at
/// `view.index` or the first of its kind), as a mask of that part alone, as measured
/// (neither inverted nor faded).
fn range_alone(mask: &params::Mask, view: MaskView) -> Option<params::Mask> {
    let kind = |k: &params::PartKind| {
        use params::PartKind as K;
        match view.part {
            MaskPart::Luminance => matches!(k, K::Luminance { .. }),
            MaskPart::Saturation => matches!(k, K::Saturation { .. }),
            MaskPart::Hue => matches!(k, K::Hue { .. }),
            MaskPart::Red => matches!(k, K::Red { .. }),
            MaskPart::Green => matches!(k, K::Green { .. }),
            MaskPart::Blue => matches!(k, K::Blue { .. }),
            MaskPart::Depth => matches!(k, K::Depth { .. }),
            MaskPart::Sky => matches!(k, K::Sky { .. }),
            MaskPart::Mask => false,
        }
    };
    let part = match view.index {
        Some(i) => mask.parts.get(i).filter(|p| kind(&p.kind))?,
        None => mask.parts.iter().find(|p| kind(&p.kind))?,
    };
    Some(params::Mask::of(vec![params::MaskPart::new(part.kind.clone(), params::MaskOp::Union)]))
}

/// What the masks of the point modules feathered whole depend on, or `None` without any.
fn point_masks_key(params: &EditParams, plan: &Plan, geometry: GeometryKey) -> Option<PointMasksKey> {
    let is_point = |m: &ModuleInstance| m.enabled && m.module.kind() >= ModuleKind::Exposure;
    // What a mask is measured on: a LUT's, on filmic's input.
    let is_before_filmic = |m: &ModuleInstance| is_point(m) && m.module.kind() < ModuleKind::Filmic;
    let masks: Vec<_> = params
        .modules
        .iter()
        .enumerate()
        .filter(|(_, m)| is_point(m))
        .flat_map(|(i, m)| {
            let before =
                move || params.modules[..i].iter().filter(|b| is_before_filmic(b)).cloned().collect::<Vec<_>>();
            // Its drawn part reads the sources' masks, computed before it (and keyed there).
            let raster = plan
                .drawn
                .iter()
                .any(|(id, d)| mask::is_segment_of(id, &m.id) && d.has_raster())
                .then_some(PointMask::Raster);
            // Invert, opacity and the blend apply afterwards, per pixel.
            let whole = mask::active(m)
                .filter(|mask| mask.feathers_whole())
                .map(|mask| PointMask::Whole(params::Mask { invert: false, opacity: 1.0, ..mask.selection() }));
            // Even with flat curves, for the histogram and the overlay.
            let tones =
                <params::ToneCurve as params::ModuleParams>::get(&m.module).and_then(Local::of).map(PointMask::Tones);
            let read = m.module.kind().maskable()
                && plan.drawn.iter().any(|(id, d)| {
                    params.modules[i + 1..].iter().any(|c| mask::is_segment_of(id, &c.id))
                        && d.sources().any(|s| s == m.id)
                });
            let source = read.then(|| PointMask::Source(mask::active(m).map(params::Mask::selection)));
            [raster, whole, tones, source].into_iter().flatten().map(move |p| {
                let before =
                    if matches!(p, PointMask::Raster | PointMask::Source(None)) { Vec::new() } else { before() };
                (m.id.clone(), before, p)
            })
        })
        .collect();
    (!masks.is_empty()).then(|| PointMasksKey {
        geometry,
        steps: plan.steps.clone(),
        drawn: plan.drawn.clone(),
        masks,
        push: params.exposure_push,
    })
}

impl DetailOp {
    /// Whether `mask` selects what the step spreads from rather than where it applies.
    fn source_mask(&self, mask: &params::Mask) -> bool {
        mask.source && matches!(self, DetailOp::Glow { .. } | DetailOp::Diffuse { .. })
    }
}

impl DetailStep {
    /// How much of the render around a region the step needs for the region's pixels.
    fn margin(&self, frame: (usize, usize)) -> usize {
        match self.op {
            DetailOp::Equalizer { params, scale } => equalizer::margin(&params, scale, frame),
            DetailOp::Glow { params, scale } => GlowOp::new(&params, scale).reach(),
            DetailOp::Grain { params, scale } => GrainOp::new(&params, scale).reach(),
            DetailOp::Diffuse { params, scale } => DiffuseOp::new(&params, scale).reach(),
        }
    }
}

/// What [`detail_pass`] gives.
struct DetailPass {
    image: Image,
    /// The masks of the masked steps over the region.
    step_masks: Vec<MaskPlane>,
    /// The masks of the steps that are raster sources, over the padded region.
    sources: Vec<(String, SourceMask)>,
}

/// A drawn part with raster shapes (`parts`, of `drawn`), completed with the masks of
/// `sources` and feathered, steered by `guide` (the geometry stage's output).
fn complete_raster(
    parts: &RasterParts,
    drawn: &Drawn,
    sources: &[(String, SourceMask)],
    guide: &Image,
    scale: f32,
) -> Vec<f32> {
    let mut plane =
        parts.combine(guide.width * guide.height, |id| sources.iter().find(|(s, _)| s == id).map(|(_, m)| m));
    mask::feather(&mut plane, guide, drawn.feather, drawn.edge_aware, scale);
    plane
}

/// The detail `steps` of `plan` on `img` (the geometry stage's output, over the padded
/// region, which is `guide`), each blended through its mask (with its drawn part from
/// `drawn`), and the masks' values over the region (`inner` within the padded render).
/// A diffuse step's output comes from `diffuse` (its index in `steps`, parameters, scale
/// and input), which may stop the pass (`None`).
#[allow(clippy::too_many_arguments)] // the pass's inputs, where it starts and its two hooks
fn detail_pass(
    mut img: Image,
    steps: &[DetailStep],
    plan: &Plan,
    drawn: &DrawnMasks,
    guide: &Image,
    inner: Region,
    start: usize,
    mut offload: impl FnMut(usize, Image, Option<&[f32]>) -> Offload,
    mut keep: impl FnMut(usize, &Image),
) -> Option<DetailPass> {
    let mut step_masks = Vec::new();
    let mut sources: Vec<(String, SourceMask)> = Vec::new();
    let origin = (plan.padded.x, plan.padded.y);
    // `img` is what the steps before `start` give (none of which may have a mask or be a
    // raster source: `kept_start`).
    for (i, step) in steps.iter().enumerate().skip(start) {
        // The mask, measured on the step's input.
        let values = step.mask.as_ref().map(|m| {
            // Its drawn planes, those with raster parts completed.
            let completed: Vec<Option<Vec<f32>>> = (0..m.drawn.len())
                .map(|k| {
                    let parts = drawn.raster(&mask::segment_id(&m.id, k))?;
                    Some(complete_raster(parts, &m.drawn[k], &sources, guide, plan.scale))
                })
                .collect();
            let segment = |k: usize| match completed.get(k) {
                Some(Some(c)) => Some(c.as_slice()),
                Some(None) => {
                    let id = mask::segment_id(&m.id, k);
                    drawn.planes.iter().find(|q| q.id == id).map(|q| q.alpha.as_slice())
                }
                None => None,
            };
            let plane = segment(0);
            if m.mask.feathers_whole() {
                let mut v = Selection::new(&m.mask).eval_all(&img.pixels, segment);
                mask::feather(&mut v, &img, m.mask.feather, m.mask.edge_aware, plan.scale);
                let stage = MaskStage::parametric(&m.mask);
                v.into_iter().map(|a| stage.finish(a)).collect::<Vec<f32>>()
            } else {
                let stage = MaskStage::new(&m.mask, !m.drawn.is_empty());
                let drawn = |k: usize| if stage.drawn { plane.map_or(0.0, |q| q[k]) } else { 1.0 };
                img.pixels.iter().enumerate().map(|(k, px)| stage.eval(*px, drawn(k))).collect::<Vec<f32>>()
            }
        });
        // A source mask selects what the step spreads from; the others where it lands.
        let source = values.as_deref().filter(|_| step.mask.as_ref().is_some_and(|m| step.op.source_mask(&m.mask)));
        if step.active {
            let before = values.as_ref().filter(|_| source.is_none()).map(|_| img.clone());
            // The step's output: computed elsewhere, or here by `here`.
            let mut run = |input: Image, source: Option<&[f32]>, here: &dyn Fn(&mut Image)| {
                let out = match offload(i, input, source) {
                    Offload::Done(out) => out,
                    Offload::Here(mut out) => {
                        here(&mut out);
                        out
                    }
                    Offload::Stop => return None,
                };
                keep(i, &out);
                Some(out)
            };
            match step.op {
                DetailOp::Equalizer { params, scale } => {
                    img = run(img, None, &|img| equalizer::apply_in_frame(img, &params, scale, plan.frame))?;
                }
                DetailOp::Glow { params, scale } => {
                    let op = GlowOp::new(&params, scale);
                    img = run(img, source, &|img| op.apply_from(img, origin, source))?;
                }
                DetailOp::Grain { params, scale } => {
                    let op = GrainOp::new(&params, scale);
                    img = run(img, None, &|img| op.apply(img, origin))?;
                }
                DetailOp::Diffuse { params, scale } => {
                    let op = DiffuseOp::new(&params, scale);
                    let diffuse = |img: &mut Image| op.apply(img, origin);
                    match source {
                        // The masked part, diffused, over the rest: (1 − m)·in + D(m·in).
                        Some(m) => {
                            let mut input = img.clone();
                            input.pixels.iter_mut().zip(m).for_each(|(p, m)| *p = p.map(|c| c * m));
                            let mut out = run(input, None, &diffuse)?;
                            out.pixels.iter_mut().zip(&img.pixels).zip(m).for_each(|((o, p), m)| {
                                (0..3).for_each(|c| o[c] += (1.0 - m) * p[c]);
                            });
                            img = out;
                        }
                        None => img = run(img, None, &diffuse)?,
                    }
                }
            }
            if let (Some(mut out), Some(m), Some(values)) = (before, step.mask.as_ref(), values.as_ref()) {
                Blend::scene(&m.mask).mix_all(&mut out.pixels, &img.pixels, values);
                img.pixels = out.pixels;
            }
        }
        let (Some(m), Some(values)) = (step.mask.as_ref(), values) else {
            if step.source {
                sources.push((step.id.clone(), None));
            }
            continue;
        };
        let plane = MaskPlane { id: m.id.clone(), alpha: values };
        step_masks.push(plane.crop(plan.padded.width, inner));
        if step.source {
            sources.push((plane.id, Some(plane.alpha)));
        }
    }
    Some(DetailPass { image: img, step_masks, sources })
}

/// Identifies the output of `plan`'s detail step `i` (one computed elsewhere): the geometry
/// stage's output it starts from, the render's frame and padded region, and the steps
/// up to it (with their masks).
/// Identifies a mask feathered whole (the `n`th of `key`'s masks) and its input.
fn mask_key(key: &PointMasksKey, n: usize) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    format!("{:?} {:?} {:?} {:?} {}", key.geometry, key.steps, key.drawn, &key.masks[..=n], key.push).hash(&mut h);
    h.finish()
}

/// Identifies [`Developer::mask_job_image`]'s image.
fn image_key(gkey: &GeometryKey, plan: &Plan) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    format!("{gkey:?} {:?} {:?} {:?}", plan.frame, plan.padded, plan.steps).hash(&mut h);
    h.finish()
}

fn step_key(gkey: &GeometryKey, plan: &Plan, i: usize) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    format!("{gkey:?} {:?} {:?} {:?}", plan.frame, plan.padded, &plan.steps[..=i]).hash(&mut h);
    h.finish()
}

/// The active diffuse, equalizer, glow and grain instances, with their parameters at `scale`
/// (spatial parameters are expressed in full-resolution pixels) and their masks.
fn detail_steps(params: &EditParams, scale: f32, maps: MapFingerprints) -> Vec<DetailStep> {
    // The instances raster shapes of later masks read.
    let read = |i: usize| {
        let id = &params.modules[i].id;
        params.modules[i + 1..]
            .iter()
            .filter(|c| c.enabled)
            .filter_map(mask::active)
            .any(|c| Drawn::segments(params, c).iter().any(|d| d.sources().any(|s| s == id)))
    };
    params
        .modules
        .iter()
        .enumerate()
        .filter(|(_, m)| m.enabled)
        .filter_map(|(i, m)| {
            let op = match &m.module {
                Module::ContrastEqualizer(e) => DetailOp::Equalizer { params: *e, scale },
                Module::Glow(g) => DetailOp::Glow { params: *g, scale },
                Module::Grain(g) => DetailOp::Grain { params: *g, scale },
                Module::Diffuse(d) => DetailOp::Diffuse { params: *d, scale },
                _ => return None,
            };
            let active = match op {
                DetailOp::Equalizer { params, .. } => !params.is_identity(),
                DetailOp::Glow { params, scale } => GlowOp::new(&params, scale).active(),
                DetailOp::Grain { params, scale } => GrainOp::new(&params, scale).active(),
                DetailOp::Diffuse { params, scale } => DiffuseOp::new(&params, scale).active(),
            };
            let mask = mask::active(m).map(|mask| {
                let drawn = Drawn::segments(params, mask).into_iter().map(|d| d.with_maps(maps)).collect();
                Box::new(StepMask { id: m.id.clone(), mask: mask.clone(), drawn })
            });
            let source = read(i);
            (active || source).then_some(DetailStep { op, mask, active, source, id: m.id.clone() })
        })
        .collect()
}
