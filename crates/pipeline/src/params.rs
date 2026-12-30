//! Edit parameters — the "recipe" applied to a RAW file.
//!
//! A recipe is a list of module instances. The pipeline order is fixed by module
//! kind (the declaration order of [`ModuleKind`]); instances of the same kind run in
//! list order. A kind with no enabled instance is skipped, so an empty list renders
//! the camera's colours without exposure or tone mapping.
//!
//! Recipes are serialised as JSON (camelCase) and stored by the server next to each
//! photo; the TypeScript mirror lives in `packages/pipeline/src/params.ts`. Every
//! field has a default so that older/partial recipes keep deserialising, and v1/v2
//! recipes (one fixed section per module) are migrated on load.
//!
//! The working space is linear Rec.2020 with a D65 white. The base image is balanced
//! for D65 light, so every recipe since v6 starts with a colour calibration instance
//! that adapts it to the scene's light ("as shot" by default).

mod v2;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::metadata::PhotoMetadata;
pub use crate::shapes::Shape;

/// v2: the sigmoid tone mapper was replaced by filmic; shadows/highlights got their own section.
/// v3: a list of module instances instead of one section per module.
/// v4: filmic's latitude/balance became independent toe/shoulder sizes.
/// v5: filmic's toe/shoulder measure the linear share instead of the curved one.
/// v6: colour calibration replaces warmth/tint, and does the white balance.
/// v7: colour balance replaces colour (saturation/vibrance) and shadows/highlights.
/// v8: colour balance's global chroma, saturation and brilliance are added to each
///     range's (the ranges' weights add up to 1, so it looks the same).
/// v9: a RAW file's +0.7 EV push is the recipe's hidden `exposure_push`, no longer in the
///     first exposure instance's `ev` (which now starts at the camera's compensation).
pub const CURRENT_VERSION: u32 = 10;

/// The push a RAW file's recipe starts with (Ansel's default exposure for RAW files: cameras
/// keep highlight headroom that their JPEG engines brighten back). Not shown: the exposure
/// slider starts at 0, the camera's own exposure.
pub const DEFAULT_PUSH: f32 = 0.7;

/// Before v9, a new RAW recipe's first exposure carried the push (and an exposure without
/// `ev` meant it).
pub(crate) const V8_EXPOSURE_EV: f64 = 0.7;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(try_from = "Value")]
pub struct EditParams {
    pub version: u32,
    /// In pipeline order (see [`EditParams::normalize`]).
    pub modules: Vec<ModuleInstance>,
    /// Drawn shapes by id, referenced by retouch spots and masks. Only the referenced
    /// ones are kept; left out of the JSON when there are none.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub shapes: BTreeMap<String, Shape>,
    /// EV applied at the exposure stage, before every exposure instance (a gain of its
    /// own, applied whether or not there are any): [`DEFAULT_PUSH`] for a RAW file, 0
    /// for other images and for older recipes whose first exposure didn't carry it (see
    /// [`migrate_push`]). Hidden from the user. Left out of the JSON when 0.
    #[serde(rename = "exposurePush", default, skip_serializing_if = "is_zero")]
    pub exposure_push: f32,
}

fn is_zero(v: &f32) -> bool {
    *v == 0.0
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModuleInstance {
    /// Unique within the recipe; stable across edits (history entries refer to it).
    pub id: String,
    /// Shown next to the module name, to tell instances apart ("sky").
    pub label: Option<String>,
    pub enabled: bool,
    /// Serialised as `"kind"` and `"params"`.
    #[serde(flatten)]
    pub module: Module,
    /// Where the instance applies (roadmap 4.5); everywhere without one. Only kinds that
    /// [`ModuleKind::maskable`] keep theirs. Left out of the JSON when absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mask: Option<Mask>,
    /// Its auto-tune is to run (roadmap 8.7: a preset or style asked for it), and hasn't
    /// yet: the renderer that resolves it (in TS) writes the values and drops the flag.
    /// Rendering ignores it. Only kinds that [`ModuleKind::auto_tunable`] keep it; left
    /// out of the JSON when false.
    #[serde(rename = "autoTune", skip_serializing_if = "std::ops::Not::not")]
    pub auto_tune: bool,
}

/// Implemented by the parameters of each module kind.
pub trait ModuleParams: Default + Into<Module> + 'static {
    const KIND: ModuleKind;
    fn get(module: &Module) -> Option<&Self>;
    fn get_mut(module: &mut Module) -> Option<&mut Self>;
}

macro_rules! modules {
    ($($(#[$doc:meta])* $kind:ident),* $(,)?) => {
        /// A module and its parameters.
        #[derive(Clone, Debug, PartialEq, Serialize)]
        #[serde(tag = "kind", content = "params", rename_all = "camelCase")]
        pub enum Module {
            $($kind($kind)),*
        }

        /// Module kinds, in pipeline order.
        #[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
        #[serde(rename_all = "camelCase")]
        pub enum ModuleKind {
            $($(#[$doc])* $kind),*
        }

        impl ModuleKind {
            pub const ALL: &[ModuleKind] = &[$(ModuleKind::$kind),*];
        }

        impl Module {
            pub fn kind(&self) -> ModuleKind {
                match self {
                    $(Module::$kind(_) => ModuleKind::$kind),*
                }
            }

            /// A module with default parameters.
            pub fn default_for(kind: ModuleKind) -> Self {
                match kind {
                    $(ModuleKind::$kind => Module::$kind($kind::default())),*
                }
            }

            /// Missing (`null`) parameters are the defaults, and so are missing fields.
            fn from_json(kind: ModuleKind, params: Value) -> serde_json::Result<Self> {
                if params.is_null() {
                    return Ok(Self::default_for(kind));
                }
                Ok(match kind {
                    $(ModuleKind::$kind => Module::$kind(serde_json::from_value(params)?)),*
                })
            }
        }

        $(
            impl ModuleParams for $kind {
                const KIND: ModuleKind = ModuleKind::$kind;

                fn get(module: &Module) -> Option<&Self> {
                    match module {
                        Module::$kind(p) => Some(p),
                        #[allow(unreachable_patterns)]
                        _ => None,
                    }
                }

                fn get_mut(module: &mut Module) -> Option<&mut Self> {
                    match module {
                        Module::$kind(p) => Some(p),
                        #[allow(unreachable_patterns)]
                        _ => None,
                    }
                }
            }

            impl From<$kind> for Module {
                fn from(p: $kind) -> Self {
                    Module::$kind(p)
                }
            }
        )*
    };
}

modules! {
    /// Raw denoise (AI), on the sensor's mosaic before demosaicing. Single instance, RAW
    /// files only.
    RawDenoise,
    /// Another photo blended into the base image, as cameras' multiple exposures do.
    /// Single instance.
    MultipleExposure,
    /// Spot removal, on the base image (sensor frame), before lens correction.
    Retouch,
    /// Lens correction (distortion, TCA, vignetting), in the geometry stage. Single instance.
    Lens,
    /// Geometry stage: orientation, straighten, crop, resample. Single instance.
    Geometry,
    /// Spatial stage. Diffuse or sharpen first: deblurring wants the unblurred image.
    Diffuse,
    ContrastEqualizer,
    /// Light spreading from the highlights (bloom, halation), added to the image.
    Glow,
    /// Film grain, the last spatial stage: the image made of silver-halide crystals.
    Grain,
    /// Point stage (one fused pass), in linear Rec.2020.
    Exposure,
    /// White balance (chromatic adaptation) and channel mixing.
    ColorCalibration,
    /// Grading by tonal range: chroma, saturation and brilliance (Ansel's colour balance
    /// rgb), and a light correction and channel mix per range (its split-toning rgb).
    ColorBalance,
    ColorPrimaries,
    ToneCurve,
    /// Scene-referred → display-referred. Single instance.
    Filmic,
    /// Display-referred, after filmic: creative 3D LUTs.
    Lut,
}

impl ModuleKind {
    /// Kinds whose extra instances are dropped on load.
    pub fn single_instance(self) -> bool {
        matches!(
            self,
            ModuleKind::RawDenoise
                | ModuleKind::MultipleExposure
                | ModuleKind::Lens
                | ModuleKind::Geometry
                | ModuleKind::Filmic
        )
    }

    /// Kinds with an auto-tune a preset or style can ask for: filmic's white and black
    /// exposure, the tone curve's node range, colour primaries' picked colours placed again
    /// at the hue of their areas. Must match `AUTO_TUNE_KINDS` in TS.
    pub fn auto_tunable(self) -> bool {
        matches!(self, ModuleKind::Filmic | ModuleKind::ToneCurve | ModuleKind::ColorPrimaries)
    }

    /// Kinds whose instances can have a [`Mask`]: multiple exposure (on the base, see
    /// [`crate::ops::multiple_exposure`]), the spatial and point modules before filmic,
    /// and the creative LUTs after it. Must match `MASKABLE_KINDS` in TS.
    pub fn maskable(self) -> bool {
        matches!(
            self,
            ModuleKind::MultipleExposure
                | ModuleKind::Diffuse
                | ModuleKind::ContrastEqualizer
                | ModuleKind::Glow
                | ModuleKind::Grain
                | ModuleKind::Exposure
                | ModuleKind::ColorCalibration
                | ModuleKind::ColorBalance
                | ModuleKind::ColorPrimaries
                | ModuleKind::ToneCurve
                | ModuleKind::Lut
        )
    }

    /// Kinds whose mask may select what the module spreads from rather than where it
    /// applies ([`Mask::source`]). Must match `SOURCE_MASK_KINDS` in TS.
    pub fn source_maskable(self) -> bool {
        matches!(self, ModuleKind::Diffuse | ModuleKind::Glow)
    }

    /// Whether the kind blends display-referred (after filmic, on encoded sRGB) rather
    /// than scene-referred (see [`crate::ops::blend`]).
    pub fn display_referred(self) -> bool {
        self > ModuleKind::Filmic
    }

    /// The camelCase name used in JSON, also the id of the first instance.
    pub fn name(self) -> String {
        match serde_json::to_value(self) {
            Ok(Value::String(s)) => s,
            _ => unreachable!("module kinds serialise as strings"),
        }
    }
}

/// The recipe a new image starts with: Ansel's defaults for RAW files, a +0.7 EV
/// push (hidden: [`DEFAULT_PUSH`]) and exposure at 0, white balance as shot (colour calibration), colour balance's
/// "Colorfulness: standard" preset and filmic, marked for its auto-tune (whoever has
/// the image runs it; renderers ignore the mark). Must match `defaultEditParams` in TS.
impl Default for EditParams {
    fn default() -> Self {
        let mut params = Self {
            version: CURRENT_VERSION,
            modules: Vec::new(),
            shapes: BTreeMap::new(),
            exposure_push: DEFAULT_PUSH,
        };
        params.add(Exposure::default());
        params.add(ColorCalibration::default());
        params.add(ColorBalance { saturation: [0.45, 0.2, 0.2], ..ColorBalance::default() });
        let filmic = params.add(Filmic::default());
        params.modules[filmic].auto_tune = true;
        params
    }
}

impl EditParams {
    /// The recipe a new image starts with, given what its file contains: the default
    /// recipe, plus lens correction when the file embeds correction data; nothing for
    /// an image that isn't a RAW file (it's developed already). Must match
    /// `defaultRecipe` in TS without lensfun's database (which only TS reads).
    pub fn default_for(metadata: &PhotoMetadata) -> Self {
        if metadata.image_format.is_some() {
            return Self { modules: Vec::new(), exposure_push: 0.0, ..Self::default() };
        }
        let mut params = Self::default();
        if metadata.lens_correction.is_some() {
            params.add(Lens::default());
        }
        let ev = default_exposure(metadata.exposure_bias);
        if ev != Exposure::default().ev {
            params.get_mut::<Exposure>().ev = ev;
        }
        params
    }

    pub fn from_json(json: &str) -> crate::Result<Self> {
        if json.trim().is_empty() {
            return Ok(Self::default());
        }
        Ok(serde_json::from_str(json)?)
    }

    /// Enabled instances of a kind, in pipeline order.
    pub fn all<T: ModuleParams>(&self) -> impl Iterator<Item = &T> {
        self.modules.iter().filter(|m| m.enabled).filter_map(|m| T::get(&m.module))
    }

    /// The first enabled instance of a kind.
    pub fn get<T: ModuleParams>(&self) -> Option<&T> {
        self.all().next()
    }

    /// The first instance of a kind, enabled, or a new one with default parameters.
    pub fn get_mut<T: ModuleParams>(&mut self) -> &mut T {
        let i = match self.modules.iter().position(|m| m.module.kind() == T::KIND) {
            Some(i) => i,
            None => self.add(T::default()),
        };
        let instance = &mut self.modules[i];
        instance.enabled = true;
        T::get_mut(&mut instance.module).expect("instance has the right kind")
    }

    /// Remove all instances of a kind.
    pub fn remove(&mut self, kind: ModuleKind) {
        self.modules.retain(|m| m.module.kind() != kind);
    }

    /// Append an enabled instance after the others of its kind; returns its index.
    pub fn add(&mut self, module: impl Into<Module>) -> usize {
        let module = module.into();
        let kind = module.kind();
        let id = self.fresh_id(kind, |_| false);
        let i = self.modules.partition_point(|m| m.module.kind() <= kind);
        self.modules.insert(i, ModuleInstance { id, label: None, enabled: true, module, mask: None, auto_tune: false });
        i
    }

    /// `kind`, or `kind-2`, `kind-3`… : the first id that isn't taken.
    fn fresh_id(&self, kind: ModuleKind, taken: impl Fn(&str) -> bool) -> String {
        let name = kind.name();
        let free = |id: &str| !taken(id) && !self.modules.iter().any(|m| m.id == id);
        if free(&name) {
            return name;
        }
        (2..).map(|n| format!("{name}-{n}")).find(|id| free(id)).expect("unbounded")
    }

    /// Make a recipe valid: unique non-empty ids, one instance of single-instance
    /// kinds (the first, without a label: there's nothing to tell it from), pipeline order, masks only on maskable kinds, no spots or
    /// mask parts without their shape (nor other masks on multiple exposure's), and no shapes that nothing uses. Must match
    /// `normalizeEditParams` in TS.
    pub fn normalize(&mut self) {
        self.version = CURRENT_VERSION;
        if !self.exposure_push.is_finite() {
            self.exposure_push = 0.0;
        }
        let mut seen = std::collections::HashSet::new();
        self.modules.retain(|m| !m.module.kind().single_instance() || seen.insert(m.module.kind()));
        for m in &mut self.modules {
            if m.module.kind().single_instance() {
                m.label = None;
            }
        }
        self.modules.sort_by_key(|m| m.module.kind()); // stable

        let mut ids = std::collections::HashSet::new();
        for i in 0..self.modules.len() {
            if self.modules[i].id.is_empty() || ids.contains(&self.modules[i].id) {
                let kind = self.modules[i].module.kind();
                self.modules[i].id = String::new();
                self.modules[i].id = self.fresh_id(kind, |id| ids.contains(id));
            }
            ids.insert(self.modules[i].id.clone());
        }

        let shapes = &self.shapes;
        for m in &mut self.modules {
            if let Module::ColorPrimaries(p) = &mut m.module {
                p.colors.truncate(MAX_CONTROL_COLORS);
            }
            if let Module::Retouch(r) = &mut m.module {
                r.spots.retain(|s| shapes.contains_key(&s.shape));
            }
            let kind = m.module.kind();
            if !kind.maskable() {
                m.mask = None;
            }
            m.auto_tune &= kind.auto_tunable();
            if let Some(mask) = &mut m.mask {
                // Multiple exposure's mask is made on the sensor, before any other mask.
                let on_base = kind == ModuleKind::MultipleExposure;
                mask.parts.retain(|p| match &p.kind {
                    PartKind::Shape { shape } => shapes.contains_key(shape),
                    PartKind::Raster { .. } => !on_base,
                    _ => true,
                });
                mask.source &= kind.source_maskable();
            }
        }
        let used: std::collections::HashSet<String> = self.shape_refs().map(str::to_owned).collect();
        self.shapes.retain(|id, _| used.contains(id));
    }

    /// The ids of the shapes the modules refer to (enabled or not), in order, with
    /// repeats: retouch spots, then the instance's mask.
    pub fn shape_refs(&self) -> impl Iterator<Item = &str> {
        self.modules.iter().flat_map(|m| {
            let spots = match &m.module {
                Module::Retouch(r) => r.spots.iter().map(|s| s.shape.as_str()).collect::<Vec<_>>(),
                _ => Vec::new(),
            };
            let mask = m.mask.iter().flat_map(Mask::shape_refs);
            spots.into_iter().chain(mask).collect::<Vec<_>>()
        })
    }
}

/// A module instance as stored, before validation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawInstance {
    #[serde(default)]
    id: String,
    #[serde(default)]
    label: Option<String>,
    #[serde(default = "yes")]
    enabled: bool,
    kind: ModuleKind,
    #[serde(default)]
    params: Value,
    #[serde(default)]
    mask: Option<Mask>,
    /// Only `true` counts: anything else is no auto-tune, rather than an invalid recipe.
    #[serde(default, deserialize_with = "is_true")]
    auto_tune: bool,
}

fn yes() -> bool {
    true
}

fn is_true<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    Ok(Value::deserialize(d)? == Value::Bool(true))
}

/// Mixers stored before `logMix` existed: one that was edited keeps mixing linearly, as it
/// rendered; an untouched one (the identity: nothing to render differently) takes the
/// default, log. Only the rows count: log mixing leaves colour balance's temperatures
/// alone. Must match `defaultLogMix` in TS.
fn default_log_mix(json: &mut Value) {
    fn fix(mixer: &mut Value) {
        let Some(m) = mixer.as_object_mut() else { return };
        if m.contains_key("logMix") {
            return;
        }
        let row = |key: &str, i: usize| match m.get(key) {
            None => true,
            Some(v) => v.as_array().is_some_and(|r| {
                r.len() == 3 && r.iter().enumerate().all(|(j, c)| c.as_f64() == Some(if i == j { 1.0 } else { 0.0 }))
            }),
        };
        if !(row("red", 0) && row("green", 1) && row("blue", 2)) {
            m.insert("logMix".into(), Value::from(0.0));
        }
    }
    let Some(modules) = json.get_mut("modules").and_then(Value::as_array_mut) else { return };
    for m in modules {
        let kind = m.get("kind").and_then(Value::as_str).unwrap_or_default().to_owned();
        let Some(params) = m.get_mut("params") else { continue };
        match kind.as_str() {
            "colorCalibration" => fix(params),
            "colorBalance" => {
                for range in ["shadows", "midtones", "highlights"] {
                    if let Some(mixer) = params.get_mut(range) {
                        fix(mixer);
                    }
                }
            }
            _ => {}
        }
    }
}

impl TryFrom<Value> for EditParams {
    type Error = serde_json::Error;

    fn try_from(mut json: Value) -> Result<Self, Self::Error> {
        default_log_mix(&mut json);
        migrate_filmic(&mut json);
        migrate_multiple_exposure(&mut json);
        migrate_masks(&mut json);
        let version = json.get("version").and_then(Value::as_u64).unwrap_or(0);
        if version < 9 {
            legacy_exposure_ev(&mut json);
        }
        let white_balance = if version < 6 { take_white_balance(&mut json) } else { Vec::new() };
        if version < 7 {
            migrate_color_balance(&mut json);
        }
        let mut params = if version >= 3 || json.get("modules").is_some() {
            let raw = match json.get("modules") {
                Some(modules) => Vec::<RawInstance>::deserialize(&retire_kinds(modules))?,
                None => Vec::new(),
            };
            let modules = raw
                .into_iter()
                .map(|m| {
                    Ok(ModuleInstance {
                        id: m.id,
                        label: m.label,
                        enabled: m.enabled,
                        module: Module::from_json(m.kind, m.params)?,
                        mask: m.mask,
                        auto_tune: m.auto_tune,
                    })
                })
                .collect::<serde_json::Result<_>>()?;
            let shapes = match json.get("shapes") {
                Some(Value::Null) | None => BTreeMap::new(),
                Some(shapes) => BTreeMap::<String, Shape>::deserialize(shapes)?,
            };
            let exposure_push = json.get("exposurePush").and_then(Value::as_f64).unwrap_or(0.0) as f32;
            EditParams { version: CURRENT_VERSION, modules, shapes, exposure_push }
        } else {
            serde_json::from_value::<v2::EditParams>(json)?.into()
        };
        if version < 6 {
            // The base image used to be balanced as shot; now colour calibration does it.
            let calibration = ColorCalibration::from_white_balance(&white_balance);
            params.modules.push(ModuleInstance {
                id: String::new(),
                label: None,
                enabled: true,
                module: calibration.into(),
                mask: None,
                auto_tune: false,
            });
        }
        if version < 9 {
            migrate_push(&mut params);
        }
        params.normalize();
        Ok(params)
    }
}

/// v10 (roadmap 4.22): a mask stored before parts (its shapes in `drawn`, each with an
/// `op`, then a range per channel and `depth`) becomes the list giving the same mask: its
/// shapes in order, then its depth range and its other ranges, intersected. A raster
/// shape (another instance's mask, once a shape) becomes a part, its invert and opacity
/// the part's, and leaves the recipe's shapes. Masks that have parts are left alone.
/// Must match `migrateMasks` in TS.
pub(crate) fn migrate_masks(json: &mut Value) {
    let rasters: BTreeMap<String, Value> = match json.get_mut("shapes").and_then(Value::as_object_mut) {
        Some(shapes) => {
            let ids: Vec<String> = shapes
                .iter()
                .filter(|(_, s)| s.get("type").and_then(Value::as_str) == Some("raster"))
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter().filter_map(|id| shapes.remove(&id).map(|s| (id, s))).collect()
        }
        None => BTreeMap::new(),
    };
    let Some(modules) = json.get_mut("modules").and_then(Value::as_array_mut) else { return };
    for mask in modules.iter_mut().filter_map(|m| m.get_mut("mask")).filter_map(Value::as_object_mut) {
        migrate_mask(mask, &rasters);
    }
}

/// [`migrate_masks`] for one mask (an object), given the recipe's raster shapes by id.
pub(crate) fn migrate_mask(mask: &mut serde_json::Map<String, Value>, rasters: &BTreeMap<String, Value>) {
    const RANGES: [&str; 7] = ["depth", "luminance", "saturation", "hue", "red", "green", "blue"];
    let legacy = mask.contains_key("drawn") || RANGES.iter().any(|k| mask.contains_key(*k));
    if mask.contains_key("parts") || !legacy {
        mask.remove("drawn");
        RANGES.iter().for_each(|k| _ = mask.remove(*k));
        return;
    }
    let mut parts = Vec::new();
    if let Some(Value::Array(drawn)) = mask.remove("drawn") {
        for d in drawn {
            let Some(shape) = d.get("shape").and_then(Value::as_str) else { continue };
            let op = d.get("op").cloned().unwrap_or_else(|| "union".into());
            let part = match rasters.get(shape) {
                Some(r) => serde_json::json!({
                    "kind": "raster",
                    "source": r.get("source").cloned().unwrap_or_else(|| "".into()),
                    "op": op,
                    "invert": r.get("invert").cloned().unwrap_or(Value::Bool(false)),
                    "opacity": r.get("opacity").cloned().unwrap_or_else(|| 1.into()),
                }),
                None => serde_json::json!({ "kind": "shape", "shape": shape, "op": op }),
            };
            parts.push(part);
        }
    }
    for kind in RANGES {
        if let Some(range @ Value::Array(_)) = mask.remove(kind) {
            parts.push(serde_json::json!({ "kind": kind, "range": range, "op": "intersection" }));
        }
    }
    mask.insert("parts".into(), Value::Array(parts));
}

/// Kinds that were removed, and whose instances are dropped on load (without
/// migrating them): the blur and the unsharp mask, which diffuse or sharpen replaces.
/// (TS drops every unknown kind.)
const RETIRED_KINDS: [&str; 2] = ["blur", "sharpen"];

/// `modules` without the instances of retired kinds.
fn retire_kinds(modules: &Value) -> Value {
    match modules {
        Value::Array(list) => Value::Array(
            list.iter()
                .filter(|m| !m.get("kind").and_then(Value::as_str).is_some_and(|k| RETIRED_KINDS.contains(&k)))
                .cloned()
                .collect(),
        ),
        other => other.clone(),
    }
}

/// Remove the warmth/tint white balance of a v1–v5 recipe; returns the enabled ones'
/// `(warmth, tint)`, in pipeline order. Must match `takeWhiteBalance` in TS.
fn take_white_balance(json: &mut Value) -> Vec<(f32, f32)> {
    let read = |params: Option<&Value>| {
        let get = |key: &str| params.and_then(|p| p.get(key)).and_then(Value::as_f64).unwrap_or(0.0) as f32;
        (get("warmth"), get("tint"))
    };
    if let Some(modules) = json.get_mut("modules").and_then(Value::as_array_mut) {
        let is_wb = |m: &Value| m.get("kind").and_then(Value::as_str) == Some("whiteBalance");
        let found = modules
            .iter()
            .filter(|m| is_wb(m) && m.get("enabled").and_then(Value::as_bool) != Some(false))
            .map(|m| read(m.get("params")))
            .collect();
        modules.retain(|m| !is_wb(m));
        found
    } else {
        json.as_object_mut().and_then(|o| o.remove("whiteBalance")).map(|wb| vec![read(Some(&wb))]).unwrap_or_default()
    }
}

/// v1–v6 colour (saturation/vibrance) and shadows/highlights instances become colour
/// balance instances, keeping their id, label, switch and mask (v1/v2 sections are
/// handled in `v2.rs`). The look is only approximated. Must match `migrateColorBalance`
/// in TS.
fn migrate_color_balance(json: &mut Value) {
    let Some(modules) = json.get_mut("modules").and_then(Value::as_array_mut) else { return };
    for m in modules.iter_mut() {
        let kind = m.get("kind").and_then(Value::as_str);
        let get = |key: &str| m.get("params").and_then(|p| p.get(key)).and_then(Value::as_f64).unwrap_or(0.0) as f32;
        let params = match kind {
            Some("color") => ColorBalance::from_color(get("saturation"), get("vibrance")),
            Some("shadowsHighlights") => ColorBalance::from_shadows_highlights(get("shadows"), get("highlights")),
            _ => continue,
        };
        m["kind"] = "colorBalance".into();
        m["params"] = serde_json::to_value(params).expect("colour balance serialises");
    }
}

/// Filmic's toe and shoulder (v5: linear share of each side of middle grey, %) from
/// * v1–v3 `latitude` (width of the linear part, %) and `balance` (its shift,
///   -50 … +50 %). Exact when balance is 0; otherwise it assumes equal room on both
///   sides of grey, since the old balance mixed the two.
/// * v4 `toe`/`shoulder`, which were the curved share (100 % minus the v5 value).
///
/// Must match `migrateFilmic` in TS.
fn migrate_filmic(json: &mut Value) {
    let version = json.get("version").and_then(Value::as_u64).unwrap_or(0);
    let round = |v: f64| (v.clamp(0.0, 1.0) * 10_000.0).round() / 100.0;
    let fix = |params: &mut Value| {
        let Some(p) = params.as_object_mut() else { return };
        if p.contains_key("latitude") || p.contains_key("balance") {
            let latitude = p.remove("latitude").and_then(|v| v.as_f64()).unwrap_or(10.0).clamp(0.0, 100.0) / 100.0;
            let balance = p.remove("balance").and_then(|v| v.as_f64()).unwrap_or(0.0).clamp(-50.0, 50.0) / 100.0;
            p.entry("toe").or_insert_with(|| round(latitude * (1.0 + 2.0 * balance)).into());
            p.entry("shoulder").or_insert_with(|| round(latitude * (1.0 - 2.0 * balance)).into());
        } else if version == 4 {
            for key in ["toe", "shoulder"] {
                if let Some(curved) = p.get(key).and_then(Value::as_f64) {
                    p.insert(key.into(), round(1.0 - curved / 100.0).into());
                }
            }
        }
    };
    if let Some(modules) = json.get_mut("modules").and_then(Value::as_array_mut) {
        for m in modules.iter_mut().filter(|m| m.get("kind").and_then(Value::as_str) == Some("filmic")) {
            if let Some(params) = m.get_mut("params") {
                fix(params);
            }
        }
    } else if let Some(filmic) = json.get_mut("filmic") {
        fix(filmic);
    }
}

/// Multiple exposure's gain on the other photo alone (`ev`, before `balance`) moved out:
/// to `balance`, and half of it to the exposure that follows, which gives the same image
/// (every blend scales with its inputs): added to the first enabled exposure instance when
/// it's a plain gain (no mask, no black offset), or else in an instance of its own just
/// before it. Spatial modules between them (diffuse, contrast equalizer, glow, grain) then see
/// the base that much darker. Only an enabled instance with a photo renders, so only one
/// moves the exposure. Must match `migrateMultipleExposure` in TS.
fn migrate_multiple_exposure(json: &mut Value) {
    let Some(modules) = json.get_mut("modules").and_then(Value::as_array_mut) else { return };
    // Rounded to 1e-4, as TS rounds them.
    let round = |v: f64| (v * 1e4).round() / 1e4;
    let kind = |m: &Value, k: &str| m.get("kind").and_then(Value::as_str) == Some(k);
    let enabled = |m: &Value| m.get("enabled").and_then(Value::as_bool) != Some(false);
    let mut gain = 0.0;
    for m in modules.iter_mut().filter(|m| kind(m, "multipleExposure")) {
        let renders = enabled(m) && m.get("params").and_then(|p| p.get("photo")).is_some_and(Value::is_object);
        let Some(p) = m.get_mut("params").and_then(Value::as_object_mut) else { continue };
        let Some(ev) = p.remove("ev") else { continue };
        let ev = ev.as_f64().filter(|v| v.is_finite()).unwrap_or(0.0).clamp(-10.0, 10.0);
        if ev == 0.0 {
            continue;
        }
        let balance = p.get("balance").and_then(Value::as_f64).unwrap_or(0.0);
        p.insert("balance".into(), round(balance + ev).into());
        if renders {
            gain += ev / 2.0;
        }
    }
    if gain == 0.0 {
        return;
    }
    // The base reaches glow `gain` EV darker than it did (brighter for a negative gain), the
    // exposure making up for it only after: its threshold follows, which gives the same
    // glow (its bright pass scales with the threshold, knee and all).
    for m in modules.iter_mut().filter(|m| kind(m, "glow")) {
        let Some(p) = m.get_mut("params").and_then(Value::as_object_mut) else { continue };
        let threshold = p.get("threshold").and_then(Value::as_f64).unwrap_or(f64::from(Glow::default().threshold));
        p.insert("threshold".into(), round(threshold - gain).into());
    }
    let first = modules.iter().position(|m| kind(m, "exposure") && enabled(m));
    let plain = |m: &Value| {
        m.get("mask").is_none_or(Value::is_null)
            && m.get("params").and_then(|p| p.get("black")).and_then(Value::as_f64).unwrap_or(0.0) == 0.0
    };
    match first {
        Some(i) if plain(&modules[i]) => {
            let params = &mut modules[i]["params"];
            if !params.is_object() {
                *params = Value::Object(Default::default());
            }
            let ev = params.get("ev").and_then(Value::as_f64).unwrap_or(V8_EXPOSURE_EV);
            params["ev"] = round(ev + gain).into();
        }
        at => {
            let added = serde_json::json!({
                "id": "", "label": "Multiple exposure", "enabled": true, "kind": "exposure",
                "params": { "ev": round(gain), "black": 0.0 },
            });
            modules.insert(at.unwrap_or(modules.len()), added);
        }
    }
}

/// Before v9, an exposure without `ev` had the default push: written out, since the default
/// is now 0. Must match `legacyExposureEv` in TS.
fn legacy_exposure_ev(json: &mut Value) {
    let Some(modules) = json.get_mut("modules").and_then(Value::as_array_mut) else { return };
    for m in modules {
        if m.get("kind").and_then(Value::as_str) != Some("exposure") {
            continue;
        }
        match m.get_mut("params") {
            Some(Value::Object(p)) => {
                p.entry("ev").or_insert(V8_EXPOSURE_EV.into());
            }
            _ => m["params"] = serde_json::json!({ "ev": V8_EXPOSURE_EV }),
        }
    }
}

/// v9: a RAW recipe (one with filmic, which other images never have) whose first exposure
/// instance is on and unmasked hands its push to `exposure_push` (+0.7 EV, applied before
/// it): its `ev` loses 0.7, and its black offset, now subtracted after the push, is scaled
/// by it. The same image. Others keep their instances as they are, without a push. Rounded
/// (`ev` to 1e-4, `black` to 1e-6) so that TS (`migratePush`) gives the same numbers.
pub(crate) fn migrate_push(params: &mut EditParams) {
    params.exposure_push = 0.0;
    if !params.modules.iter().any(|m| m.module.kind() == ModuleKind::Filmic) {
        return;
    }
    let Some(first) = params.modules.iter_mut().find(|m| m.module.kind() == ModuleKind::Exposure) else { return };
    if !first.enabled || crate::ops::mask::active(first).is_some() {
        return;
    }
    let Module::Exposure(e) = &mut first.module else { unreachable!("an exposure instance") };
    let gain = 2f64.powf(V8_EXPOSURE_EV);
    // `+ 0.0`: never −0.
    e.ev = (((f64::from(e.ev) - V8_EXPOSURE_EV) * 1e4).round() / 1e4 + 0.0) as f32;
    e.black = ((f64::from(e.black) * gain * 1e6).round() / 1e6 + 0.0) as f32;
    params.exposure_push = DEFAULT_PUSH;
}

/// Where a module instance applies (roadmap 4.5), 0 … 1 per pixel: its output is
/// blended with its input by this amount. See [`crate::ops::mask`] for how it's evaluated.
///
/// The mask is a list of parts (roadmap 4.22): shapes, ranges measured on the module's
/// input, a range of the photo's depth, other instances' masks. Each combines with what
/// the parts before it give, by its `op` (the first one as it is), after its own invert
/// and opacity. The result is feathered, then inverted if asked, times `opacity`. Without
/// parts the mask is 1 everywhere. Switched off, the instance applies everywhere.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Mask {
    pub enabled: bool,
    /// Combined in order (see [`MaskPart`]).
    pub parts: Vec<MaskPart>,
    /// Softens the mask's edges, in full-resolution pixels (0 = none).
    pub feather: f32,
    /// Feathering follows the image's edges (a guided filter), rather than a blur.
    pub edge_aware: bool,
    pub invert: bool,
    /// 0 … 1.
    pub opacity: f32,
    /// How the instance's output combines with its input where the mask applies (see
    /// [`crate::ops::blend`]).
    pub blend: BlendMode,
    /// The value some blend modes leave unchanged, in EV relative to middle grey
    /// (modules before filmic only): multiply, divide, screen, overlay, soft and hard light.
    pub blend_fulcrum: f32,
    /// The mask selects what the module spreads from, not where its result lands
    /// (glow and diffuse only, [`ModuleKind::source_maskable`]): a glow's light comes
    /// from the masked part only and spills past it; diffuse spreads the masked part of
    /// the image (`m·in`) and lays it over the rest (`(1 − m)·in`). The blend mode
    /// doesn't apply then.
    pub source: bool,
}

/// A part of a mask: what it selects (`kind`), inverted if asked, times `opacity`, then
/// combined with what the parts before it give by `op` (ignored for the first part).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaskPart {
    #[serde(flatten)]
    pub kind: PartKind,
    #[serde(default)]
    pub op: MaskOp,
    #[serde(default)]
    pub invert: bool,
    /// 0 … 1.
    #[serde(default = "one")]
    pub opacity: f32,
}

/// What a mask part selects. Ranges are feathered: `[a, b, c, d]` is 0 below `a`,
/// rising to 1 at `b`, 1 up to `c`, falling to 0 at `d`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum PartKind {
    /// Shape `shape` of the recipe (`EditParams::shapes`).
    Shape {
        shape: String,
    },
    /// Luminance, in EV relative to middle grey.
    Luminance {
        range: [f32; 4],
    },
    /// Saturation: distance from white in CIE 1976 u′v′ (×13, as CIELUV's s_uv); about
    /// 0.2 for skin, 1 for a saturated sky, 0 for greys.
    Saturation {
        range: [f32; 4],
    },
    /// Hue, in degrees around white in u′v′ (red ≈ 10, yellow ≈ 80, green ≈ 130, blue ≈
    /// 265); wraps around, so `[340, 350, 10, 20]` is a range. Greys have no hue: they
    /// fade out below a saturation of 0.05.
    Hue {
        range: [f32; 4],
    },
    /// Each channel of the working space (linear Rec.2020), in EV relative to middle
    /// grey, like luminance.
    Red {
        range: [f32; 4],
    },
    Green {
        range: [f32; 4],
    },
    Blue {
        range: [f32; 4],
    },
    /// The photo's depth (roadmap 4.23, [`crate::depth`]): 0 nearest … 1 farthest.
    /// Spatial rather than measured on the module's input, like shapes. It selects
    /// everything while the photo's depth map isn't loaded; never on multiple exposure.
    Depth {
        range: [f32; 4],
    },
    /// How likely each part of the photo is sky (roadmap 4.23, [`crate::sky`]): 0 … 1.
    /// A placed part, like depth: it selects everything while the photo's sky map isn't
    /// loaded; never on multiple exposure.
    Sky {
        range: [f32; 4],
    },
    /// The mask of instance `source` as it applies it (after its own invert and
    /// opacity), darktable's raster mask (roadmap 4.15): 0 where the source applies
    /// nowhere (disabled, missing, or not before the mask's instance in the pipeline), 1
    /// everywhere if it has no mask. Never on multiple exposure.
    Raster {
        source: String,
    },
}

impl PartKind {
    /// The photo map it selects a range of, and the range: depth and sky parts.
    pub fn map_range(&self) -> Option<(crate::maps::MapKind, [f32; 4])> {
        use crate::maps::MapKind;
        match self {
            PartKind::Depth { range } => Some((MapKind::Depth, *range)),
            PartKind::Sky { range } => Some((MapKind::Sky, *range)),
            _ => None,
        }
    }

    /// Whether it's measured on the module's input pixel by pixel (rather than placed:
    /// shapes, depth and other masks).
    pub fn is_range(&self) -> bool {
        matches!(
            self,
            PartKind::Luminance { .. }
                | PartKind::Saturation { .. }
                | PartKind::Hue { .. }
                | PartKind::Red { .. }
                | PartKind::Green { .. }
                | PartKind::Blue { .. }
        )
    }
}

impl MaskPart {
    /// A part selecting `kind`, combined by `op`, neither inverted nor faded.
    pub fn new(kind: PartKind, op: MaskOp) -> Self {
        Self { kind, op, invert: false, opacity: 1.0 }
    }

    /// Shape `id`, combined by `op`.
    pub fn shape(id: &str, op: MaskOp) -> Self {
        Self::new(PartKind::Shape { shape: id.into() }, op)
    }

    /// `kind` (a range), intersected with what comes before.
    pub fn range(kind: PartKind) -> Self {
        Self::new(kind, MaskOp::Intersection)
    }

    /// Its opacity, within 0 … 1.
    pub fn opacity(&self) -> f32 {
        self.opacity.clamp(0.0, 1.0)
    }

    /// `b` (what it selects at a pixel) inverted if asked, times its opacity.
    #[inline]
    pub fn alpha(&self, b: f32) -> f32 {
        (if self.invert { 1.0 - b } else { b }) * self.opacity()
    }
}

fn one() -> f32 {
    1.0
}

/// How a mask part combines with what the parts before it give (`a`, with the part's
/// alpha `b`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaskOp {
    /// `max(a, b)`.
    #[default]
    Union,
    /// `a · b`.
    Intersection,
    /// `a · (1 − b)`.
    Difference,
    /// `a + b − 2ab`: one or the other, not both.
    Exclusion,
}

impl MaskOp {
    /// `a` combined with `b`.
    #[inline]
    pub fn apply(self, a: f32, b: f32) -> f32 {
        match self {
            MaskOp::Union => a.max(b),
            MaskOp::Intersection => a * b,
            MaskOp::Difference => a * (1.0 - b),
            MaskOp::Exclusion => a + b - 2.0 * a * b,
        }
    }
}

/// How a module's output `b` combines with its input `a` (roadmap 4.11), before the
/// mask mixes the result with `a`. Must match `BLEND_MODES` in TS.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode {
    /// `b`.
    #[default]
    Normal,
    /// `max(a, b)` per channel.
    Lighten,
    /// `min(a, b)` per channel.
    Darken,
    /// `a · b / fulcrum`.
    Multiply,
    /// `a · fulcrum / b`.
    Divide,
    /// `a + b`.
    Addition,
    /// `max(a − b, 0)`.
    Subtraction,
    /// `|a − b|`.
    Difference,
    /// `(a + b) / 2`.
    Average,
    /// `√(a · b)`.
    GeometricMean,
    /// `2ab / (a + b)`.
    HarmonicMean,
    /// The usual display formulas, on values mapped so that the fulcrum is 50 %.
    Screen,
    Overlay,
    SoftLight,
    HardLight,
    /// `a`'s norm with `b`'s chromaticity.
    Chroma,
    /// `b`'s norm with `a`'s chromaticity.
    Luminance,
    /// `a` with `b`'s red, green or blue channel.
    Red,
    Green,
    Blue,
}

impl BlendMode {
    /// Whether it reads the fulcrum (when blending scene-referred).
    pub fn uses_fulcrum(self) -> bool {
        matches!(
            self,
            BlendMode::Multiply
                | BlendMode::Divide
                | BlendMode::Screen
                | BlendMode::Overlay
                | BlendMode::SoftLight
                | BlendMode::HardLight
        )
    }
}

impl Default for Mask {
    fn default() -> Self {
        Self {
            enabled: true,
            parts: Vec::new(),
            feather: 0.0,
            edge_aware: true,
            invert: false,
            opacity: 1.0,
            blend: BlendMode::Normal,
            blend_fulcrum: 0.0,
            source: false,
        }
    }
}

impl Mask {
    /// A mask of these parts, otherwise as by default.
    pub fn of(parts: Vec<MaskPart>) -> Self {
        Self { parts, ..Self::default() }
    }

    /// Whether the mask selects everything fully with the normal blend (the instance
    /// applies as if unmasked).
    pub fn is_identity(&self) -> bool {
        !self.enabled
            || (self.parts.is_empty() && !self.invert && self.opacity >= 1.0 && self.blend == BlendMode::Normal)
    }

    /// The same mask with the normal blend: what selects where it applies, without how.
    pub fn selection(&self) -> Self {
        Self { blend: BlendMode::Normal, blend_fulcrum: 0.0, source: false, ..self.clone() }
    }

    /// Whether a part is measured on the module's input (see [`PartKind::is_range`]).
    pub fn has_ranges(&self) -> bool {
        self.parts.iter().any(|p| p.kind.is_range())
    }

    /// The shapes its parts refer to, in order.
    pub fn shape_refs(&self) -> impl Iterator<Item = &str> {
        self.parts.iter().filter_map(|p| match &p.kind {
            PartKind::Shape { shape } => Some(shape.as_str()),
            _ => None,
        })
    }

    /// The ranges of its parts selecting the photo map of `kind`.
    pub fn map_ranges(&self, kind: crate::maps::MapKind) -> impl Iterator<Item = [f32; 4]> + '_ {
        self.parts.iter().filter_map(move |p| p.kind.map_range().filter(|(k, _)| *k == kind).map(|(_, r)| r))
    }

    /// Whether it may be split into placed parts (shapes, maps, other masks), cached
    /// with the spatial stages, times ranges evaluated pixel by pixel in the point pass:
    /// every part after the first range intersects, and the ranges are ones the point
    /// pass evaluates ([`crate::ops::mask::MaskStage`]): luminance and channel ranges in
    /// any number, at most one plain saturation and one plain hue range. Any other mask
    /// with ranges is computed whole, like one feathered (see `crate::ops::mask`).
    pub fn splits(&self) -> bool {
        let Some(first) = self.parts.iter().position(|p| p.kind.is_range()) else { return true };
        let plain = |p: &MaskPart| !p.invert && p.opacity() >= 1.0;
        let count = |f: fn(&PartKind) -> bool| self.parts.iter().filter(|p| f(&p.kind)).count();
        let lone = |f: fn(&PartKind) -> bool| count(f) <= 1 && self.parts.iter().filter(|p| f(&p.kind)).all(plain);
        self.parts[first.max(1)..].iter().all(|p| p.op == MaskOp::Intersection)
            && lone(|k| matches!(k, PartKind::Saturation { .. }))
            && lone(|k| matches!(k, PartKind::Hue { .. }))
    }

    /// Whether the whole mask is computed with the spatial stages, on the module's input
    /// (see `crate::ops::mask`): it has ranges, and a feather or parts it can't split.
    pub fn feathers_whole(&self) -> bool {
        self.has_ranges() && (self.feather > 0.0 || !self.splits())
    }
}

/// Spot removal (roadmap 4.4), after Ansel's `retouch.c` (see [`crate::ops::retouch`]):
/// each spot is a shape of the recipe and what to do inside it, applied in list order.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Retouch {
    pub spots: Vec<Spot>,
}

impl Retouch {
    pub fn is_identity(&self) -> bool {
        self.spots.is_empty()
    }
}

/// A retouch spot: shape `shape` of the recipe, filled according to `mode`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Spot {
    /// Id of the shape in `EditParams::shapes`.
    pub shape: String,
    pub mode: SpotMode,
    /// Heal and clone: where the pixels come from, as an offset from the shape in
    /// normalised sensor coordinates.
    pub source: [f32; 2],
    /// 0 … 1, on top of the shape's own opacity.
    pub opacity: f32,
    /// Fill: the colour, linear Rec.2020 (the base image's, balanced for D65 light).
    pub color: [f32; 3],
    /// Blur: Gaussian sigma in full-resolution pixels.
    pub radius: f32,
}

impl Default for Spot {
    fn default() -> Self {
        Self {
            shape: String::new(),
            mode: SpotMode::Heal,
            source: [0.0, 0.0],
            opacity: 1.0,
            color: [0.18, 0.18, 0.18],
            radius: 4.0,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SpotMode {
    /// Copy the source, then match it to the target's surroundings (Poisson blend).
    #[default]
    Heal,
    /// Copy the source as it is.
    Clone,
    /// Paint `color`.
    Fill,
    /// Blur what is there.
    Blur,
    /// Fill from the edge: what surrounds the shape, interpolated smoothly across it
    /// (no source). For small spots: it has no texture of its own.
    Inpaint,
}

/// Lens correction (see [`crate::lens`]): from the data embedded in the file, or from
/// lensfun's database (`lensfun`). Each strength scales the correction: 0 is off, 1 as
/// specified, up to 2.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Lens {
    pub distortion: f32,
    /// Transverse chromatic aberration.
    pub tca: f32,
    pub vignetting: f32,
    /// Lensfun's correction for this shot, used instead of the file's embedded data.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lensfun: Option<LensfunProfile>,
}

impl Default for Lens {
    fn default() -> Self {
        Self { distortion: 1.0, tca: 1.0, vignetting: 1.0, lensfun: None }
    }
}

/// Lensfun's correction for one shot (roadmap 3.6): a lens of its database, matched (or
/// chosen) and interpolated for the shot's focal length and aperture by the app
/// (`lensfun.ts`). Kept in the recipe, so renders don't need the database and an update
/// of it doesn't move edits. Coefficients are lensfun's, in its own units: see
/// [`crate::lens::LensProfile::from_lensfun`]. Mirrors `LensfunProfile` in TS.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LensfunProfile {
    /// The lens's model name in lensfun's database.
    pub lens: String,
    /// The camera's crop factor (a full-frame diagonal over its sensor's).
    pub crop_factor: f32,
    /// The crop factor and aspect ratio of the sensor the lens was calibrated with.
    pub calib_crop_factor: f32,
    pub calib_aspect_ratio: f32,
    /// What the coefficients were interpolated for (the shot's): mm, and the f-number.
    pub focal_length: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub f_number: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub distortion: Option<LensfunTerms<DistortionModel>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tca: Option<LensfunTerms<TcaModel>>,
    /// Lensfun's `pa` model: k1, k2, k3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vignetting: Option<[f32; 3]>,
}

/// A lensfun model and its terms, in the database's order (missing ones are 0).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LensfunTerms<M> {
    pub model: M,
    pub terms: Vec<f32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DistortionModel {
    /// k1
    Poly3,
    /// k1, k2
    Poly5,
    /// a, b, c
    Ptlens,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TcaModel {
    /// kr, kb
    Linear,
    /// vr, vb, cr, cb, br, bb
    Poly3,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Exposure {
    /// Exposure compensation in EV, from the camera's own exposure (a RAW file's push,
    /// [`EditParams::exposure_push`], comes before it).
    pub ev: f32,
    /// Scene-linear black level offset, subtracted before the exposure gain (after the push).
    pub black: f32,
}

impl Default for Exposure {
    fn default() -> Self {
        Self { ev: 0.0, black: 0.0 }
    }
}

/// A new photo's exposure: the exposure compensation the camera was set to, taken back
/// (Ansel's "compensate camera exposure", in the slider itself): a photo shot at −0.3 EV
/// starts at +0.3 EV, on top of the hidden push. Mirrored by TS `defaultExposure`.
pub fn default_exposure(exposure_bias: Option<f64>) -> f32 {
    let bias = exposure_bias.filter(|b| b.is_finite()).unwrap_or(0.0).clamp(-5.0, 5.0);
    (((Exposure::default().ev as f64 - bias) * 100.0).round() / 100.0) as f32
}

/// Colour calibration, after Ansel's `channelmixerrgb.c` (see [`crate::ops::calibration`]):
/// chromatic adaptation from the scene's light to the working space's white (D65),
/// gamut compression, then mixing in the adaptation's space (RGB channels,
/// colourfulness, brightness and grey). Units are Ansel's.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ColorCalibration {
    /// The light to adapt from.
    pub illuminant: Illuminant,
    /// Correlated colour temperature of the daylight and black body illuminants, in
    /// kelvin, 1667 … 25000.
    pub temperature: f32,
    pub fluorescent: Fluorescent,
    pub led: Led,
    /// Chromaticity of the custom illuminant (CIE 1931 xy).
    pub x: f32,
    pub y: f32,
    /// The space the light is adapted and colours are mixed in. "As shot" always uses CAT16.
    pub adaptation: Adaptation,
    /// Gamut compression, 0 … 12 (0 = off): pulls the most saturated bright colours
    /// toward white.
    pub gamut: f32,
    /// Clip negative values (colours outside the spectral locus) at each step.
    pub clip: bool,
    /// Output channels as a mix of the input ones, -2 … 2 each.
    pub red: [f32; 3],
    pub green: [f32; 3],
    pub blue: [f32; 3],
    /// Scale each mix so that its coefficients add up to 1 (greys stay grey).
    pub normalize_red: bool,
    pub normalize_green: bool,
    pub normalize_blue: bool,
    /// How much of the mix is read in log, 0 … 1 (`ops::log_mix`): 0 mixes amounts of
    /// light, 1 their ratios (each channel a weighted geometric mean of the inputs), with
    /// the same greys and luminance. 1 by default; a recipe without it reads 0 if its mix
    /// was edited, as it rendered then ([`default_log_mix`]).
    pub log_mix: f32,
    /// How much of the mix applies, 0 … 2: the matrix becomes `I + s·(M − I)`.
    pub mixer_strength: f32,
    /// Colourfulness of colours along each channel, -1 … 1.
    pub colorfulness: [f32; 3],
    /// Make the colourfulness changes add up to 0.
    pub normalize_colorfulness: bool,
    /// Brightness of colours along each channel, -1 … 1.
    pub brightness: [f32; 3],
    pub normalize_brightness: bool,
    /// Monochrome: the output is this mix of the channels when any is non-zero, -2 … 2.
    pub grey: [f32; 3],
    pub normalize_grey: bool,
}

impl Default for ColorCalibration {
    fn default() -> Self {
        let [x, y] = crate::color::white_xy().map(|v| (v * 1e4).round() / 1e4);
        Self {
            illuminant: Illuminant::AsShot,
            // The working space's white, D65 (Ansel's 5003 K is its D50).
            temperature: 6504.0,
            fluorescent: Fluorescent::F3,
            led: Led::B5,
            x,
            y,
            adaptation: Adaptation::Cat16,
            gamut: 1.0,
            clip: true,
            red: [1.0, 0.0, 0.0],
            green: [0.0, 1.0, 0.0],
            blue: [0.0, 0.0, 1.0],
            normalize_red: true,
            normalize_green: true,
            normalize_blue: true,
            log_mix: 1.0,
            mixer_strength: 1.0,
            colorfulness: [0.0; 3],
            normalize_colorfulness: false,
            brightness: [0.0; 3],
            normalize_brightness: false,
            grey: [0.0; 3],
            normalize_grey: false,
        }
    }
}

impl ColorCalibration {
    /// The default, with the gains of v1–v5 warmth/tint instances (`(warmth, tint)`,
    /// applied after the white balance) folded into the channel mix. Must match
    /// `fromWhiteBalance` in TS.
    pub fn from_white_balance(instances: &[(f32, f32)]) -> Self {
        let mut p = Self::default();
        let mut gains = [1.0f64; 3];
        for &(warmth, tint) in instances {
            let warmth = warmth.clamp(-1.0, 1.0) as f64 * 0.5;
            let tint = tint.clamp(-1.0, 1.0) as f64 * 0.35;
            let wb = [warmth.exp2(), (-tint).exp2(), (-warmth).exp2()];
            // They preserved luminance.
            let luma = crate::color::LUMA_REC2020.map(f64::from);
            let y = wb[0] * luma[0] + wb[1] * luma[1] + wb[2] * luma[2];
            gains = [0, 1, 2].map(|c| gains[c] * (wb[c] / y));
        }
        if gains != [1.0; 3] {
            let round = |v: f64| ((v * 1e6).round() / 1e6 + 0.0) as f32;
            let mix = crate::ops::calibration::mix_for_rgb_gains(gains).map(|row| row.map(round));
            [p.red, p.green, p.blue] = mix;
            (p.normalize_red, p.normalize_green, p.normalize_blue) = (false, false, false);
            // Mixed as these recipes rendered.
            p.log_mix = 0.0;
        }
        p
    }
}

/// The light colour calibration adapts from. Ansel's, without the auto-detection
/// modes (a one-shot action here; it sets a daylight, black body or custom illuminant).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Illuminant {
    /// What the camera's white balance was set for.
    #[default]
    AsShot,
    /// The working space's white (D65): no adaptation.
    Pipeline,
    /// CIE daylight at `temperature` (black body below 4000 K).
    Daylight,
    /// Planckian (black body) radiator at `temperature`.
    BlackBody,
    /// CIE A (incandescent).
    A,
    /// CIE E (equal energy).
    E,
    Fluorescent,
    Led,
    /// `x`, `y`.
    Custom,
}

/// CIE fluorescent illuminants.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fluorescent {
    F1,
    F2,
    #[default]
    F3,
    F4,
    F5,
    F6,
    F7,
    F8,
    F9,
    F10,
    F11,
    F12,
}

/// CIE LED illuminants.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Led {
    B1,
    B2,
    B3,
    B4,
    #[default]
    B5,
    Bh1,
    Rgb1,
    V1,
    V2,
}

/// Chromatic adaptation transform. Ansel's non-linear Bradford is left out.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Adaptation {
    /// CIECAM16's (the most accurate).
    #[default]
    Cat16,
    /// Bradford, as in ICC v4.
    LinearBradford,
    /// Von Kries scaling in XYZ.
    Xyz,
    /// None: mix in linear Rec.2020 and leave the light alone.
    None,
}

/// The colour temperature colour balance's mixers leave alone: the working space's
/// white, D65 (Ansel's 5003 K is its D50).
pub const NEUTRAL_TEMPERATURE: f32 = 6504.0;

/// Colour balance, after Ansel's `colorbalancergb.c` (the master tab) and
/// `splittoningrgb.c` (a light correction and channel mix per range); see
/// [`crate::ops::color_balance`]. The image is split into shadows, mid-tones and
/// highlights by luminance, with weights that always add up to 1.
///
/// The grading arrays hold `[shadows, mid-tones, highlights]`. The weights adding up
/// to 1, the same value in all three acts everywhere: what v7's separate global value
/// did (read from a 4-value array, it's added to each).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ColorBalance {
    /// Rotation of every hue, in degrees, -180 … 180.
    pub hue_shift: f32,
    /// Chroma for the muted colours more than for the saturated ones, -1 … 1.
    pub vibrance: f32,
    /// Linear chroma, -2 … 2 (-1: grey, 1: double).
    #[serde(deserialize_with = "grading")]
    pub chroma: [f32; 3],
    /// Perceptual saturation (dt UCS), -2 … 2.
    #[serde(deserialize_with = "grading")]
    pub saturation: [f32; 3],
    /// Perceptual brilliance (dt UCS), -2 … 2.
    #[serde(deserialize_with = "grading")]
    pub brilliance: [f32; 3],
    /// The light correction and channel mix of each range.
    pub shadows: ToneMixer,
    pub midtones: ToneMixer,
    pub highlights: ToneMixer,
    /// Centre of the mid-tones, EV relative to middle grey.
    pub fulcrum: f32,
    /// Width of the mid-tones, EV between the half-way points of their two edges, ≥ 0.
    pub midtones_range: f32,
    /// How gradually the shadows turn into the mid-tones: the EV over which the
    /// shadows' weight goes from 90 % to 10 %, ≥ 0.01.
    pub shadows_falloff: f32,
    /// The same, between the mid-tones and the highlights.
    pub highlights_falloff: f32,
    /// Luminance taken as white by saturation and brilliance, EV relative to middle grey.
    pub white_fulcrum: f32,
    /// How much of the module's change applies, 0 … 2, in ratios: each channel becomes
    /// `in · (out / in)^strength`, so past 1 the change goes further and stays positive.
    pub strength: f32,
}

impl Default for ColorBalance {
    fn default() -> Self {
        Self {
            hue_shift: 0.0,
            vibrance: 0.0,
            chroma: [0.0; 3],
            saturation: [0.0; 3],
            brilliance: [0.0; 3],
            shadows: ToneMixer::default(),
            midtones: ToneMixer::default(),
            highlights: ToneMixer::default(),
            // Wide shadows and highlights, centred a little under middle grey: narrower
            // ones left most of a typical photo to the mid-tones.
            fulcrum: -1.0,
            midtones_range: 3.0,
            shadows_falloff: 4.0,
            highlights_falloff: 4.0,
            // Ansel's default, 1 EV (a luminance of 2): log₂(2 / 0.1845).
            white_fulcrum: 3.44,
            strength: 1.0,
        }
    }
}

impl ColorBalance {
    /// The strength, within its range.
    pub fn strength(&self) -> f32 {
        self.strength.clamp(0.0, 2.0)
    }

    /// The mixers of the shadows, mid-tones and highlights.
    pub fn mixers(&self) -> [&ToneMixer; 3] {
        [&self.shadows, &self.midtones, &self.highlights]
    }

    /// The defaults with the tonal ranges v7 recipes started with, which migrated
    /// recipes keep (`brilliance` by range depends on them). Must match `legacyRanges` in TS.
    pub(crate) fn with_v7_ranges() -> Self {
        Self { fulcrum: 0.0, midtones_range: 4.0, shadows_falloff: 2.0, highlights_falloff: 2.0, ..Self::default() }
    }

    /// What a v1–v6 colour instance (saturation and vibrance, -1 … 1) becomes,
    /// approximately. Must match `fromColor` in TS.
    pub fn from_color(saturation: f32, vibrance: f32) -> Self {
        let mut p = Self::with_v7_ranges();
        p.chroma = [saturation.clamp(-1.0, 1.0); 3];
        p.vibrance = vibrance.clamp(-1.0, 1.0);
        p
    }

    /// What a v1–v6 shadows/highlights instance (-1 … 1 each) becomes, approximately.
    /// Must match `fromShadowsHighlights` in TS.
    pub fn from_shadows_highlights(shadows: f32, highlights: f32) -> Self {
        let mut p = Self::with_v7_ranges();
        p.brilliance[0] = shadows.clamp(-1.0, 1.0);
        p.brilliance[2] = highlights.clamp(-1.0, 1.0);
        p
    }
}

/// A colour balance grading array: `[shadows, mid-tones, highlights]`, or v7's
/// `[global, shadows, mid-tones, highlights]` with the global value added to each (each
/// clamped to ±1 first, as v7 rendered them), rounded to 1e-4 so that TS (in f64) gets
/// the same. Must match `foldGrading` in TS.
fn grading<'de, D: serde::Deserializer<'de>>(d: D) -> Result<[f32; 3], D::Error> {
    let v = Vec::<f32>::deserialize(d)?;
    let c = |x: f32| x.clamp(-1.0, 1.0);
    let add = |g: f32, r: f32| ((c(g) as f64 + c(r) as f64) * 1e4).round() as f32 / 1e4;
    match v[..] {
        [s, m, h] => Ok([s, m, h]),
        [g, s, m, h] => Ok([add(g, s), add(g, m), add(g, h)]),
        _ => Err(serde::de::Error::invalid_length(v.len(), &"3 or 4 values")),
    }
}

/// One range's mixer in colour balance, after Ansel's split-toning rgb: a chromatic
/// adaptation (CAT16) from a light of `temperature` to the working space's white,
/// then a 3×3 mix of the channels, in linear Rec.2020.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneMixer {
    /// Correlated colour temperature of the light to correct, in kelvin, 1667 … 25000
    /// (daylight, black body below 4000 K). [`NEUTRAL_TEMPERATURE`] changes nothing.
    pub temperature: f32,
    /// Output channels as a mix of the input ones, -2 … 2 each.
    pub red: [f32; 3],
    pub green: [f32; 3],
    pub blue: [f32; 3],
    /// Scale each mix so that its coefficients add up to 1 (greys stay grey).
    pub normalize_red: bool,
    pub normalize_green: bool,
    pub normalize_blue: bool,
    /// How much of the range's mix is read in log, 0 … 1 (`ops::log_mix`), as colour
    /// calibration's `log_mix`; the adaptation from `temperature` stays linear.
    pub log_mix: f32,
}

impl Default for ToneMixer {
    fn default() -> Self {
        Self {
            temperature: NEUTRAL_TEMPERATURE,
            red: [1.0, 0.0, 0.0],
            green: [0.0, 1.0, 0.0],
            blue: [0.0, 0.0, 1.0],
            normalize_red: true,
            normalize_green: true,
            normalize_blue: true,
            log_mix: 1.0,
        }
    }
}

/// Colour primaries, after Ansel's `colorprimaries.c`: moves control colours placed
/// around the hue circle on a recessed Rec.2020 gamut, and spreads those edits smoothly
/// over all colours. Ansel's are the six primaries and secondaries, the default; here
/// they're a list (roadmap 4.21): any hues, up to [`MAX_CONTROL_COLORS`], moved, added
/// (picked from the photo) and removed. Units are Ansel's.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", from = "ColorPrimariesJson")]
pub struct ColorPrimaries {
    /// The control colours, by position around the hue circle.
    pub colors: Vec<ControlColor>,
    /// Scene exposure of the brightest colour the edits reach, in EV, -2 … 16. Brighter
    /// pixels keep the edit at the gamut boundary.
    pub white_level: f32,
    /// How saturated the control colours are, 0 … 100 % of the Rec.2020 gamut.
    pub gamut_coverage: f32,
    /// Reach of each edit along brightness, 1 … 100 %.
    pub brightness_smoothing: f32,
    /// Reach of each edit along saturation, 0.01 … 2.
    pub saturation_smoothing: f32,
    /// Reach of each edit around the hue circle, in radians, 0.01 … 2π.
    pub hue_smoothing: f32,
    /// Saturation below which edits fade out, so greys stay grey; 0 … 2 (0 = off).
    pub neutral_protection: f32,
}

/// The most control colours a colour primaries instance holds.
pub const MAX_CONTROL_COLORS: usize = 12;

/// Where Ansel's six control colours are: red, yellow, green, cyan, blue, magenta.
pub const ANSEL_POSITIONS: [f32; 6] = [0.0, 60.0, 120.0, 180.0, 240.0, 300.0];

/// One of colour primaries' control colours: where it is on the hue circle, and its edit.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ControlColor {
    /// Its place on the hue circle, in degrees, 0 … 360: red 0, yellow 60, green 120,
    /// cyan 180, blue 240, magenta 300 (the corners of the RGB cube seen down its grey
    /// axis, through which the gamut's edges run straight).
    pub position: f32,
    /// The area of the photo it was picked from, read again by the module's auto-tune
    /// (left, top, right, bottom, in normalised sensor coordinates); None: placed by hand.
    pub area: Option<[f32; 4]>,
    #[serde(flatten)]
    pub edit: Primary,
}

impl ControlColor {
    pub fn at(position: f32) -> Self {
        Self { position, ..Default::default() }
    }
}

/// [`ColorPrimaries`] as stored: recipes before roadmap 4.21 name Ansel's six
/// (`red` … `magenta`) instead of listing `colors`.
#[derive(Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct ColorPrimariesJson {
    colors: Option<Vec<ControlColor>>,
    red: Primary,
    yellow: Primary,
    green: Primary,
    cyan: Primary,
    blue: Primary,
    magenta: Primary,
    white_level: f32,
    gamut_coverage: f32,
    brightness_smoothing: f32,
    saturation_smoothing: f32,
    hue_smoothing: f32,
    neutral_protection: f32,
}

impl Default for ColorPrimariesJson {
    fn default() -> Self {
        let d = ColorPrimaries::default();
        Self {
            colors: None,
            red: Primary::default(),
            yellow: Primary::default(),
            green: Primary::default(),
            cyan: Primary::default(),
            blue: Primary::default(),
            magenta: Primary::default(),
            white_level: d.white_level,
            gamut_coverage: d.gamut_coverage,
            brightness_smoothing: d.brightness_smoothing,
            saturation_smoothing: d.saturation_smoothing,
            hue_smoothing: d.hue_smoothing,
            neutral_protection: d.neutral_protection,
        }
    }
}

impl From<ColorPrimariesJson> for ColorPrimaries {
    fn from(j: ColorPrimariesJson) -> Self {
        let named = [j.red, j.yellow, j.green, j.cyan, j.blue, j.magenta];
        let mut colors = j.colors.unwrap_or_else(|| {
            ANSEL_POSITIONS
                .iter()
                .zip(named)
                .map(|(&position, edit)| ControlColor { position, area: None, edit })
                .collect()
        });
        colors.truncate(MAX_CONTROL_COLORS);
        Self {
            colors,
            white_level: j.white_level,
            gamut_coverage: j.gamut_coverage,
            brightness_smoothing: j.brightness_smoothing,
            saturation_smoothing: j.saturation_smoothing,
            hue_smoothing: j.hue_smoothing,
            neutral_protection: j.neutral_protection,
        }
    }
}

impl Default for ColorPrimaries {
    #[allow(clippy::approx_constant)] // Ansel's 0.7071, not 1/√2 exactly: see below.
    fn default() -> Self {
        Self {
            colors: ANSEL_POSITIONS.iter().map(|&p| ControlColor::at(p)).collect(),
            white_level: 1.0,
            gamut_coverage: 67.0,
            brightness_smoothing: 100.0,
            // Ansel's 1/√2, rounded as it rounds it (and mirrored in params.ts).
            saturation_smoothing: 0.7071,
            hue_smoothing: 0.7071,
            neutral_protection: 0.0,
        }
    }
}

impl ColorPrimaries {
    /// Whether any colour is moved; otherwise the module does nothing.
    pub fn is_identity(&self) -> bool {
        self.colors.iter().all(|c| c.edit == Primary::default())
    }
}

/// The edit of one control colour of colour primaries.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Primary {
    /// Hue rotation in degrees, -180 … 180.
    pub hue: f32,
    /// Saturation shift in %, -100 … 100.
    pub saturation: f32,
    /// Brightness shift, -0.25 … 0.25.
    pub brightness: f32,
    /// Hue contrast in %, -200 … 200 (the slider's soft range ±100): hues on either side
    /// pushed away from this one (more hue separation), or pulled towards it when
    /// negative. At 100 % the hue halfway to a neighbouring control colour lands on it;
    /// further, hues cross.
    pub contrast: f32,
    /// Where hue contrast pushes hardest, 0 … 100 %: at 0, halfway to the neighbours
    /// (hues next to this one barely move); towards 100, right beside this colour, so the
    /// hues on either side split away from it.
    pub split: f32,
}

/// Number of nodes of each tone curve.
pub const TONE_CURVE_NODES: usize = 9;
/// Default exposure of the first and last tone curve nodes, in EV relative to middle
/// grey (every 1.5 EV between).
pub const TONE_CURVE_RANGE: [f32; 2] = [-9.0, 3.0];
/// Narrowest range of a tone curve's nodes, in EV.
pub const TONE_CURVE_MIN_RANGE: f32 = 1.0;
/// Largest offset a tone curve node takes, in EV either way (Ansel's tone equalizer's).
pub const TONE_CURVE_MAX_OFFSET: f32 = 2.0;

/// Tone curve, after Ansel's `rgbcurve.c` and the controls of its tone equalizer (see
/// [`crate::ops::tone_curve`]): each curve is an exposure offset in EV (0 leaves the
/// image alone, ±[`TONE_CURVE_MAX_OFFSET`]) at [`TONE_CURVE_NODES`] input exposures
/// evenly spread over `range`, drawn smoothly through them. Past the end nodes the
/// offset stays that of the end node.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ToneCurve {
    /// One curve for all channels (`rgb`), or one per channel.
    pub channels: CurveChannels,
    /// With linked channels: what the curve reads, scaling the three channels alike so
    /// that hues and saturation are kept; `None` applies it to each channel (colours
    /// shift, as with film).
    pub preserve_colors: RgbNorm,
    /// Input exposure of the first and last nodes, EV relative to middle grey; usually
    /// fitted to the image (`Developer::tone_curve_input`). See [`ToneCurve::range`].
    pub range: [f32; 2],
    pub rgb: [f32; TONE_CURVE_NODES],
    pub red: [f32; TONE_CURVE_NODES],
    pub green: [f32; TONE_CURVE_NODES],
    pub blue: [f32; TONE_CURVE_NODES],
    /// Read each pixel's exposure from an edge-aware smoothed mask of its surroundings
    /// rather than from the pixel (Ansel's tone equalizer): areas move as a whole and
    /// keep their texture. The curve is then linked and scales the pixel as a whole
    /// (see [`ToneCurve::local_norm`]).
    pub preserve_detail: bool,
    /// With `preserve_detail`: the mask's smoothing diameter, a fraction of the frame's
    /// long side, [`TONE_SMOOTHING_RANGE`].
    pub smoothing: f32,
    /// With `preserve_detail`: how closely the mask follows edges (Ansel's "edges
    /// refinement"), [`TONE_EDGE_RANGE`]; higher keeps more of them.
    pub edge_refinement: f32,
    /// How much of the curves applies: their offsets (EV) are scaled by it, 0 (off) to
    /// [`TONE_STRENGTH_MAX`], 1 as drawn; negative inverts them (down to its opposite).
    pub strength: f32,
}

/// Largest strength a tone curve takes (its opposite the smallest: the curves inverted).
pub const TONE_STRENGTH_MAX: f32 = 2.0;
/// Smoothing diameters a tone curve's mask takes (fractions of the long side).
pub const TONE_SMOOTHING_RANGE: [f32; 2] = [0.001, 1.0];
/// Edge refinements a tone curve's mask takes.
pub const TONE_EDGE_RANGE: [f32; 2] = [0.01, 10000.0];

impl Default for ToneCurve {
    fn default() -> Self {
        let flat = [0.0; TONE_CURVE_NODES];
        Self {
            channels: CurveChannels::Linked,
            preserve_colors: RgbNorm::Luminance,
            range: TONE_CURVE_RANGE,
            rgb: flat,
            red: flat,
            green: flat,
            blue: flat,
            preserve_detail: false,
            // Ansel's: 5 % of the long side, edges refinement 1.
            smoothing: 0.05,
            edge_refinement: 1.0,
            strength: 1.0,
        }
    }
}

impl ToneCurve {
    /// The norm a curve preserving detail reads and scales the pixel by: what
    /// `preserve_colors` says, or the euclidean norm (Ansel's default) without one.
    pub fn local_norm(&self) -> RgbNorm {
        match self.preserve_colors {
            RgbNorm::None => RgbNorm::Norm,
            norm => norm,
        }
    }

    /// `range` as used: at least [`TONE_CURVE_MIN_RANGE`] wide (widened upward). Must
    /// match `toneCurveRange` in TS.
    pub fn range(&self) -> [f32; 2] {
        let [lo, hi] = self.range;
        [lo, hi.max(lo + TONE_CURVE_MIN_RANGE)]
    }

    /// The curves in use: `rgb` (linked channels, or preserving detail), or red, green
    /// and blue.
    pub fn curves(&self) -> Vec<&[f32; TONE_CURVE_NODES]> {
        match self.channels {
            _ if self.preserve_detail => vec![&self.rgb],
            CurveChannels::Linked => vec![&self.rgb],
            CurveChannels::Independent => vec![&self.red, &self.green, &self.blue],
        }
    }

    /// `strength` as used, in −[`TONE_STRENGTH_MAX`] … [`TONE_STRENGTH_MAX`].
    pub fn strength(&self) -> f32 {
        if self.strength.is_nan() { 1.0 } else { self.strength.clamp(-TONE_STRENGTH_MAX, TONE_STRENGTH_MAX) }
    }

    /// Whether the curves leave the image alone: all flat at 0, or no strength.
    pub fn is_identity(&self) -> bool {
        self.strength() == 0.0 || self.curves().iter().all(|c| c.iter().all(|&v| v == 0.0))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CurveChannels {
    #[default]
    Linked,
    Independent,
}

/// A single value standing for a pixel's RGB, scaled so that a grey's is its value.
/// Ansel's norms, without "sum" (the average, once scaled).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RgbNorm {
    /// No norm: each channel on its own.
    None,
    /// The working space's luminance (Y).
    #[default]
    Luminance,
    /// The largest channel.
    Max,
    Average,
    /// Euclidean norm, ÷ √3.
    Norm,
    /// `(r³ + g³ + b³) / (r² + g² + b²)`: the brighter channels weigh more.
    Power,
}

/// Number of control nodes of each contrast equalizer curve.
pub const EQUALIZER_NODES: usize = 6;

/// Contrast equalizer, after Ansel's `atrous.c`: local contrast and denoising per
/// detail size, from coarse (first node, about a fifth of the image) to fine (last
/// node, a few full-resolution pixels). Each curve passes through its six nodes,
/// evenly spaced; values are 0 … 1, as in Ansel.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ContrastEqualizer {
    /// Luminance detail gain, `(2y)²`: 0.5 leaves the image alone, 1 is ×4.
    pub luma: [f32; EQUALIZER_NODES],
    /// Colour detail gain, like `luma`.
    pub chroma: [f32; EQUALIZER_NODES],
    /// Edge awareness: higher values keep strong edges out of the coarser sizes, which
    /// avoids halos. 0.5 by default.
    pub edges: [f32; EQUALIZER_NODES],
    /// Luminance noise threshold: detail weaker than this is removed. 0 = off.
    pub luma_denoise: [f32; EQUALIZER_NODES],
    /// Colour noise threshold, like `luma_denoise`.
    pub chroma_denoise: [f32; EQUALIZER_NODES],
    /// Strength of the curves relative to their defaults, -2 … 2 (1 = as drawn).
    pub mix: f32,
}

impl Default for ContrastEqualizer {
    fn default() -> Self {
        Self {
            luma: [0.5; EQUALIZER_NODES],
            chroma: [0.5; EQUALIZER_NODES],
            edges: [0.5; EQUALIZER_NODES],
            luma_denoise: [0.0; EQUALIZER_NODES],
            chroma_denoise: [0.0; EQUALIZER_NODES],
            mix: 1.0,
        }
    }
}

impl ContrastEqualizer {
    /// Whether the curves change the image (the edges curve alone doesn't).
    pub fn is_identity(&self) -> bool {
        let d = Self::default();
        self.mix == 0.0
            || (self.luma == d.luma
                && self.chroma == d.chroma
                && self.luma_denoise == d.luma_denoise
                && self.chroma_denoise == d.chroma_denoise)
    }
}

/// Raw denoise (AI), see [`crate::denoise`]: a network trained by Ansel's ansel-denoise
/// subtracts the noise it estimates from the sensor's mosaic, conditioned on the
/// camera's noise profile.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RawDenoise {
    /// Opacity of the correction, 0 (none) … 1: `original + strength·(denoised − original)`.
    pub strength: f32,
    /// Which network: a model is a version, a size and a variant, and stays as it was
    /// for a recipe that names it (a newer version is offered, not applied).
    pub model: DenoiseModel,
    /// Scales the noise the network is told to expect, everywhere, 0 … 2 (upstream's
    /// "global correction").
    pub noise_level: f32,
    /// Scales it per CFA colour (R, G, B), 0.5 … 8. The defaults carry the noise
    /// profiles' calibration.
    pub corrections: [f32; 3],
}

impl Default for RawDenoise {
    fn default() -> Self {
        Self {
            strength: crate::denoise::DEFAULT_STRENGTH,
            model: DenoiseModel::default(),
            noise_level: 1.0,
            corrections: crate::denoise::DEFAULT_CORRECTIONS,
        }
    }
}

/// A raw denoise network: ansel-denoise's `denoise-<size>-<variant>-v<version>.anselnn`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DenoiseModel {
    /// The weights' version (ours: we pin upstream's files by hash), 1 for now.
    pub version: u32,
    pub size: DenoiseSize,
    pub variant: DenoiseVariant,
}

impl Default for DenoiseModel {
    fn default() -> Self {
        // Upstream's default without a GPU (there's no GPU path yet): quarter.
        Self { version: 1, size: DenoiseSize::Quarter, variant: DenoiseVariant::Multi }
    }
}

impl DenoiseModel {
    /// Its file's name without the extension, e.g. `denoise-half-multi-v1`: its id.
    pub fn id(&self) -> String {
        let size = match self.size {
            DenoiseSize::Quarter => "quarter",
            DenoiseSize::Half => "half",
            DenoiseSize::Large => "large",
        };
        let variant = match self.variant {
            DenoiseVariant::Single => "single",
            DenoiseVariant::Multi => "multi",
        };
        format!("denoise-{size}-{variant}-v{}", self.version)
    }
}

/// Width of the network: each is fitted on its own, so they don't give the same image.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DenoiseSize {
    #[default]
    Quarter,
    Half,
    Large,
}

/// The fine network alone, or guided by a coarse one on the binned image (less
/// low-frequency colour noise).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DenoiseVariant {
    Single,
    #[default]
    Multi,
}

/// Glow (see [`crate::ops::glow`]): what is brighter than a threshold spreads around,
/// tinted, and is added to the image as light. Bloom, halation, diffusion filters.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Glow {
    /// Where the glow starts, EV over middle grey (0.1845) of the module's input
    /// (before exposure), measured on each pixel's brightest channel. -4 … 8.
    pub threshold: f32,
    /// How gradually pixels start to glow around the threshold (the soft knee's half
    /// width, as a fraction of it), 0 … 1. Not the glow's shape: see `falloff`.
    pub softness: f32,
    /// Spread of the glow (the widest Gaussian's sigma), in full-resolution pixels.
    pub radius: f32,
    /// Shape of the glow, -1 … 1: a tight halo around the lights (-1), an even mix (0),
    /// or a long faint tail (1).
    pub falloff: f32,
    /// Amount of light added: the glow carries `strength` times the light above the
    /// threshold. 0 = off.
    pub strength: f32,
    /// Hue of the tint, degrees (0 red, 120 green, 240 blue), with `saturation`.
    pub hue: f32,
    /// Saturation of the tint, 0 (the light's own colour) … 1.
    pub saturation: f32,
    /// Round, or along one axis: both ways (an anamorphic streak) or one (motion).
    pub shape: GlowShape,
    /// Direction of a streak or a motion glow, degrees counterclockwise from the right
    /// (0: horizontal). A motion glow trails towards it.
    pub angle: f32,
    /// Spread across a streak or a motion glow, as a fraction of its spread along, 0 … 1.
    pub thickness: f32,
}

impl Default for Glow {
    fn default() -> Self {
        Self {
            threshold: 1.5,
            softness: 0.5,
            radius: 60.0,
            falloff: 0.0,
            strength: 1.5,
            hue: 20.0,
            saturation: 0.0,
            shape: GlowShape::Round,
            angle: 0.0,
            thickness: 0.05,
        }
    }
}

/// How a glow spreads: [`Glow::shape`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GlowShape {
    /// Around the lights, the same in every direction.
    #[default]
    Round,
    /// Along an axis, both ways: an anamorphic lens's streaks.
    Streak,
    /// Along an axis, one way: a trail, as if the lights moved.
    Motion,
}

/// Film grain (see [`crate::ops::grain`]): the image as layers of silver-halide crystals
/// would print it, after Ansel's photographic grain. Strength comes from the crystals:
/// fewer, larger and sparser ones make coarser grain.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Grain {
    /// One grain for all channels (black and white film), or one per colour layer.
    pub mode: GrainMode,
    /// Share of each layer's surface the crystals cover, 0 … 0.95. Sparse crystals make
    /// strong grain; a layer nearly full catches all the light, and the grain gets finer.
    pub filling: f32,
    /// Mean crystal diameter, 1 … 31: in full-resolution pixels, or in output pixels
    /// (see `relative_to`).
    pub size: f32,
    /// What the grain is sized against: the photo (reduced renders and exports show
    /// the full-size grain averaged down, as a scan would), or the output (the same
    /// grain in pixels at every size: it stays visible in small exports).
    pub relative_to: GrainRelativeTo,
    /// Crystal layers stacked through the emulsion, 1 … 64 (rounded). More layers
    /// average the grain out.
    pub layers: f32,
    /// Spread of the crystals' sizes (the standard deviation of their log), 0 … 2.
    pub size_variation: f32,
    /// How much of the light each crystal catches, EV around a layer's share
    /// (1 / layers), -1 … 1. More makes the first layers catch most of it: finer grain.
    pub capture: f32,
    /// Colour grain only: how often the colour layers' crystals are born at the same
    /// places, 0 … 1. Less makes the grain more colourful.
    pub correlation: f32,
    /// Colour grain only: how much of the grain's colour is kept, 0 (grey grain on
    /// colour layers) … 1.
    pub colorfulness: f32,
}

impl Default for Grain {
    fn default() -> Self {
        Self {
            mode: GrainMode::Mono,
            filling: 0.6,
            size: 4.0,
            relative_to: GrainRelativeTo::Photo,
            layers: 30.0,
            size_variation: 0.25,
            capture: 0.0,
            correlation: 0.67,
            colorfulness: 0.67,
        }
    }
}

/// [`Grain::relative_to`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GrainRelativeTo {
    /// Sizes in full-resolution pixels, like every spatial parameter.
    #[default]
    Photo,
    /// Sizes in the render's pixels, whatever its scale.
    Output,
}

/// [`Grain::mode`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GrainMode {
    /// One grain over every channel: black and white film.
    #[default]
    Mono,
    /// Blue, green and red sensitive layers, each with its own crystals.
    Color,
}

/// Filmic RGB tone mapping (scene-referred → display-referred), after Ansel.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Filmic {
    /// Scene exposure mapped to display white, in EV relative to middle grey.
    pub white_exposure: f32,
    /// Scene exposure mapped to display black, in EV relative to middle grey (negative).
    pub black_exposure: f32,
    /// Slope of the curve's linear part, 0 … 5.
    pub contrast: f32,
    /// Toe: the linear share of the range between black and middle grey, 0 … 100 %
    /// (the rest is the curved toe). Higher is more contrast in the shadows.
    pub toe: f32,
    /// Shoulder: the linear share of the range between middle grey and white,
    /// 0 … 100 % (the rest is the curved shoulder).
    pub shoulder: f32,
    /// AgX hue recovery, -100 (keep the film-like hue drift) … +100 (original hues).
    pub hue_preservation: f32,
    /// How strongly bright saturated colours bleach toward white.
    pub bleach: Bleach,
    /// How much the white/black range is widened (+) or narrowed (-) from the unscaled
    /// one, in %, -50 … +200. Auto-tune applies it to the range it finds; the editor
    /// keeps it in step with the white and black exposures.
    pub dynamic_range_scaling: f32,
    /// Derive the display power from the dynamic range (Ansel's "auto adjust hardness"),
    /// instead of `hardness`.
    pub auto_hardness: bool,
    /// Display power ("hardness") applied after the curve, 1 … 10, without `auto_hardness`.
    pub hardness: f32,
    /// Display luminance that black maps to, in %, 0 … 20 (Ansel's "target black luminance").
    pub black_target: f32,
    /// Display luminance that white maps to, in %, 20 … 100 (Ansel's "target white luminance").
    pub white_target: f32,
}

impl Default for Filmic {
    fn default() -> Self {
        // Ansel's defaults for RAW files, paired with its +0.7 EV exposure default.
        Self {
            white_exposure: 3.15,
            black_exposure: -8.85,
            contrast: 1.18,
            // Ansel's latitude 10 %, balance 0.
            toe: 10.0,
            shoulder: 10.0,
            hue_preservation: 0.0,
            bleach: Bleach::Medium,
            dynamic_range_scaling: 0.0,
            auto_hardness: true,
            // Ansel's.
            hardness: 4.0,
            black_target: 0.015_176_34,
            white_target: 100.0,
        }
    }
}

/// A creative 3D LUT (roadmap 4.8, see [`crate::ops::clut`]), display-referred: it runs
/// after filmic, on encoded sRGB, and the result is converted to the output space.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Lut {
    /// The LUT; none does nothing.
    pub lut: Option<LutRef>,
    pub interpolation: crate::ops::clut::Interpolation,
    /// How much of the LUT's change applies, 0 (none) to 1 (all of it): a mix of its
    /// output with its input, on encoded sRGB.
    pub strength: f32,
}

impl Default for Lut {
    fn default() -> Self {
        Self { lut: None, interpolation: Default::default(), strength: 1.0 }
    }
}

impl Lut {
    /// `strength` as used, in 0 … 1.
    pub fn strength(&self) -> f32 {
        if self.strength.is_nan() { 1.0 } else { self.strength.clamp(0.0, 1.0) }
    }
}

/// A LUT by its id: the SHA-256 of its canonical form (`Clut::id`). Renderers are given
/// the tables separately (`ClutStore`); a LUT they don't have is skipped.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LutRef {
    /// Empty for a LUT imported from another application that the user doesn't have yet
    /// (`path`): it's filled in when they add one of that name.
    pub id: String,
    /// Its name when it was chosen, to tell the user which LUT is missing.
    pub name: String,
    /// Where the application it was imported from found it (darktable's path in its LUT
    /// folder); absent for LUTs chosen here.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

/// Multiple exposure (see [`crate::ops::multiple_exposure`]): another photo blended into
/// the base image as it comes off the sensor (white balanced for D65, in the working
/// space), before retouch and geometry, as in-camera multiple exposures are. The other
/// photo is scaled to cover this one's sensor, centred.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MultipleExposure {
    /// The other photo; none does nothing.
    pub photo: Option<PhotoRef>,
    pub blend: ExposureBlend,
    /// The other photo's exposure relative to this one's, in EV, split evenly between
    /// them (this one × 2^(−balance/2), the other × 2^(balance/2)), so the blend keeps
    /// its brightness.
    pub balance: f32,
    /// Lighten and darken: how gradually they go from one photo to the other, as a
    /// difference in luminance in EV (0: a hard edge, the brighter or darker one alone).
    pub transition: f32,
    /// Clockwise quarter turns of the other photo (0…3), as this one is shown.
    pub rotation: u8,
    /// Mirror the other photo horizontally (as this one is shown), after rotating it.
    pub flip_horizontal: bool,
}

impl Default for MultipleExposure {
    fn default() -> Self {
        Self {
            photo: None,
            blend: ExposureBlend::Average,
            balance: 0.0,
            transition: 0.0,
            rotation: 0,
            flip_horizontal: false,
        }
    }
}

/// How [`MultipleExposure`] combines the photos (Fujifilm's modes).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ExposureBlend {
    /// Their sum, as two exposures on the same frame of film.
    Additive,
    /// Their mean: as bright as each.
    #[default]
    Average,
    /// The brighter of the two at each pixel (by luminance).
    Lighten,
    /// The darker of the two at each pixel.
    Darken,
}

/// Another photo by the SHA-256 of its original file. Renderers are given the photos
/// separately (`Developer::exposures_mut`); a photo they don't have is skipped.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PhotoRef {
    /// Lowercase hex.
    pub sha256: String,
    /// Its file name when it was chosen, to tell the user which photo is missing.
    pub name: String,
}

impl EditParams {
    /// The LUTs the enabled instances use, without repeats, in pipeline order.
    pub fn lut_ids(&self) -> Vec<&str> {
        let mut ids: Vec<&str> = Vec::new();
        for lut in self.all::<Lut>().filter_map(|l| l.lut.as_ref()) {
            if !ids.contains(&lut.id.as_str()) {
                ids.push(&lut.id);
            }
        }
        ids
    }

    /// The other photos the enabled instances use (multiple exposure), by SHA-256.
    pub fn exposure_photos(&self) -> Vec<&str> {
        self.all::<MultipleExposure>()
            .filter_map(|m| m.photo.as_ref())
            .map(|p| p.sha256.as_str())
            .filter(|s| !s.is_empty())
            .collect()
    }
}

/// The five Ansel v8 "AgX" colour science variants.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Bleach {
    None,
    Low,
    #[default]
    Medium,
    High,
    Extra,
}

/// Diffuse or sharpen (see [`crate::ops::diffuse`]), after Ansel's `diffuse.c`: a
/// multiscale anisotropic heat-transfer model, to deblur, add local contrast, denoise,
/// inpaint highlights or soften. Speeds and anisotropies go by order: 1st and 3rd
/// follow the low pass's gradient, 2nd and 4th the detail's; 1st and 2nd act on the
/// low pass, 3rd and 4th on the detail. The default is Ansel's "sharpen demosaicing
/// (AA filter)" preset.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Diffuse {
    /// Diffusion steps, 1 … 500 (rounded): more is stronger and slower.
    pub iterations: f32,
    /// Band size the effect is centred on, in full-resolution pixels (0: the finest).
    pub radius_center: f32,
    /// Spread of the effect around `radius_center` over band sizes, in full-resolution pixels.
    pub radius: f32,
    /// Speed of each order, -1 (sharpen) … 1 (diffuse).
    pub speed1: f32,
    pub speed2: f32,
    pub speed3: f32,
    pub speed4: f32,
    /// Direction of each order, -10 … 10: 0 in every direction, positive along edges
    /// (isophotes), negative across them (along the gradient).
    pub anisotropy1: f32,
    pub anisotropy2: f32,
    pub anisotropy3: f32,
    pub anisotropy4: f32,
    /// Extra gain on the detail bands, -1 … 1.
    pub sharpness: f32,
    /// How much edges hold the diffusion back, 0 … 6 (log₁₀ scale).
    pub edge_sensitivity: f32,
    /// Where the edge penalty starts, -2 … 2 (log₁₀ scale).
    pub edge_threshold: f32,
    /// Only diffuse (and first fill with noise) where a channel is above this, at the
    /// level of the default exposure (+0.7 EV): inpainting clipped highlights. 0: everywhere.
    pub luminance_threshold: f32,
}

impl Default for Diffuse {
    fn default() -> Self {
        Self {
            iterations: 1.0,
            radius_center: 0.0,
            radius: 8.0,
            speed1: -0.25,
            speed2: -0.25,
            speed3: -0.25,
            speed4: -0.25,
            anisotropy1: 1.0,
            anisotropy2: 1.0,
            anisotropy3: 1.0,
            anisotropy4: 1.0,
            sharpness: 0.0,
            edge_sensitivity: 1.0,
            edge_threshold: 0.0,
            luminance_threshold: 0.0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Geometry {
    /// Additional clockwise quarter turns on top of the camera orientation (0…3).
    pub rotation: u8,
    /// Mirror horizontally, after rotation.
    pub flip_horizontal: bool,
    /// Straighten angle in degrees (clockwise positive), -45 … +45: the camera's roll,
    /// undone before the perspective correction.
    pub angle: f32,
    /// Perspective correction, as a camera rotation (see [`crate::ops::perspective`]):
    /// tilt in degrees, positive for a camera that pointed up (verticals converging
    /// towards the top), -40 … +40.
    pub vertical: f32,
    /// Pan in degrees, positive for a camera that pointed left (horizontals converging
    /// towards the left), -40 … +40.
    pub horizontal: f32,
    /// Vertical shear after the rotation (`y += shear · x`), -0.5 … +0.5.
    pub shear: f32,
    /// Stretch after the correction: widths are scaled by `2^(aspect / 2)` and heights
    /// by its inverse, -1 … +1.
    pub aspect: f32,
    /// How the corrected image is framed so that no empty borders show.
    pub auto_crop: AutoCrop,
    /// Crop rectangle, normalised to the corrected (and auto-cropped) frame.
    pub crop: Crop,
}

impl Default for Geometry {
    fn default() -> Self {
        Self {
            rotation: 0,
            flip_horizontal: false,
            angle: 0.0,
            vertical: 0.0,
            horizontal: 0.0,
            shear: 0.0,
            aspect: 0.0,
            auto_crop: AutoCrop::default(),
            crop: Crop::default(),
        }
    }
}

/// How [`Geometry`] frames the straightened and perspective-corrected image.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutoCrop {
    /// The largest rectangle of the uncorrected frame's aspect within the image.
    #[default]
    Aspect,
    /// The largest rectangle of any aspect within the image.
    Area,
    /// All of the corrected image, with empty borders (black). The developer shows
    /// this while perspective guides are edited.
    Off,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Crop {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

impl Default for Crop {
    fn default() -> Self {
        Self { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }
    }
}

impl Crop {
    /// Clamp the rectangle to the unit square, with a minimum size.
    pub fn sanitized(&self) -> Crop {
        const MIN: f32 = 0.01;
        let x = self.x.clamp(0.0, 1.0 - MIN);
        let y = self.y.clamp(0.0, 1.0 - MIN);
        // Not `clamp(MIN, 1.0 - x)`: `1.0 - (1.0 - MIN)` is a little under `MIN` in f32,
        // and `clamp` panics when its bounds cross.
        Crop { x, y, width: self.width.max(MIN).min(1.0 - x), height: self.height.max(MIN).min(1.0 - y) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(p: &EditParams) -> Vec<ModuleKind> {
        p.modules.iter().map(|m| m.module.kind()).collect()
    }

    #[test]
    fn a_crop_at_the_far_edge_is_sanitized() {
        let crop = Crop { x: 1.02, y: 0.995, width: 0.12, height: 0.0 }.sanitized();
        assert!(crop.x + crop.width <= 1.0 && crop.y + crop.height <= 1.0, "{crop:?}");
        assert!(crop.width > 0.0 && crop.height > 0.0, "{crop:?}");
    }

    #[test]
    fn default_is_exposure_calibration_balance_and_filmic() {
        let p = EditParams::default();
        assert_eq!(
            kinds(&p),
            [ModuleKind::Exposure, ModuleKind::ColorCalibration, ModuleKind::ColorBalance, ModuleKind::Filmic]
        );
        assert_eq!(p.modules[1].id, "colorCalibration");
        assert_eq!(p.modules[0].id, "exposure");
        assert_eq!(p.get::<Exposure>().unwrap().ev, 0.0);
        assert_eq!(p.exposure_push, 0.7);
        assert_eq!(p.get::<ColorBalance>().unwrap().saturation, [0.45, 0.2, 0.2]);
        assert_eq!(p.get::<Filmic>(), Some(&Filmic::default()));
    }

    #[test]
    fn default_for_adds_lens_correction_when_available() {
        let plain = PhotoMetadata::default();
        assert_eq!(EditParams::default_for(&plain), EditParams::default());
        let sony = PhotoMetadata { lens_correction: Some("sony".into()), ..Default::default() };
        let p = EditParams::default_for(&sony);
        assert_eq!(
            kinds(&p),
            [
                ModuleKind::Lens,
                ModuleKind::Exposure,
                ModuleKind::ColorCalibration,
                ModuleKind::ColorBalance,
                ModuleKind::Filmic
            ]
        );
        assert_eq!(p.modules[0].id, "lens");
    }

    #[test]
    fn default_for_compensates_the_cameras_exposure() {
        let under = PhotoMetadata { exposure_bias: Some(-0.3), ..Default::default() };
        assert_eq!(EditParams::default_for(&under).get::<Exposure>().unwrap().ev, 0.3);
        assert_eq!(EditParams::default_for(&under).exposure_push, 0.7);
        let over = PhotoMetadata { exposure_bias: Some(1.0 / 3.0), ..Default::default() };
        assert_eq!(EditParams::default_for(&over).get::<Exposure>().unwrap().ev, -0.33);
        let none = PhotoMetadata { exposure_bias: Some(0.0), ..Default::default() };
        assert_eq!(EditParams::default_for(&none), EditParams::default());
    }

    /// The default recipe as it was before colour balance joined it (what old recipes migrate to).
    /// What old recipes migrate to: the default recipe without colour balance, and
    /// without filmic's auto-tune mark (it's for new images).
    fn default_without_balance() -> EditParams {
        let mut p = EditParams::default();
        p.remove(ModuleKind::ColorBalance);
        p.modules.iter_mut().for_each(|m| m.auto_tune = false);
        p
    }

    #[test]
    fn empty_json_is_default() {
        assert_eq!(EditParams::from_json("").unwrap(), EditParams::default());
        // An empty object is a v1 recipe: its modules' defaults, without colour balance.
        assert_eq!(EditParams::from_json("{}").unwrap(), default_without_balance());
    }

    #[test]
    fn round_trips() {
        let mut p = EditParams::default();
        p.get_mut::<Glow>().strength = 0.5;
        p.add(Exposure { ev: -1.0, black: 0.0 });
        let json = serde_json::to_string(&p).unwrap();
        assert!(
            json.starts_with(
                r#"{"version":10,"modules":[{"id":"glow","label":null,"enabled":true,"kind":"glow","params":"#
            ),
            "{json}"
        );
        assert_eq!(EditParams::from_json(&json).unwrap(), p);
    }

    #[test]
    fn v3_partial_json_uses_defaults() {
        let p = EditParams::from_json(
            r#"{"version":3,"modules":[{"kind":"filmic","params":{"bleach":"extra"}},{"kind":"exposure","params":{"black":0.01}},{"kind":"glow"}]}"#,
        )
        .unwrap();
        assert_eq!(
            kinds(&p),
            [ModuleKind::Glow, ModuleKind::Exposure, ModuleKind::ColorCalibration, ModuleKind::Filmic]
        );
        // The push moved out of the first exposure: its black, now after it, scaled by it.
        assert_eq!(p.get::<Exposure>(), Some(&Exposure { ev: 0.0, black: 0.016245 }));
        assert_eq!(p.exposure_push, 0.7);
        assert_eq!(p.get::<Filmic>().unwrap().bleach, Bleach::Extra);
        assert!(p.modules.iter().all(|m| m.enabled && m.label.is_none()));
    }

    #[test]
    fn normalize_fixes_ids_and_single_instances() {
        let p = EditParams::from_json(
            r#"{"version":3,"modules":[
                {"id":"a","kind":"exposure"},{"id":"a","kind":"exposure"},{"kind":"exposure"},
                {"id":"exposure-2","kind":"color"},
                {"kind":"filmic","label":"Darker","params":{"contrast":2}},{"kind":"filmic","params":{"contrast":3}}]}"#,
        )
        .unwrap();
        assert!(p.modules.iter().all(|m| m.label.is_none()), "single instances have no label");
        let ids: Vec<_> = p.modules.iter().map(|m| m.id.as_str()).collect();
        assert_eq!(ids, ["a", "exposure", "exposure-3", "colorCalibration", "exposure-2", "filmic"]);
        assert_eq!(p.get::<Filmic>().unwrap().contrast, 2.0);
    }

    #[test]
    fn disabled_instances_are_skipped() {
        let p = EditParams::from_json(r#"{"modules":[{"kind":"exposure","enabled":false,"params":{"ev":2}},{"kind":"exposure","params":{"ev":1}}]}"#).unwrap();
        assert_eq!(p.all::<Exposure>().map(|e| e.ev).collect::<Vec<_>>(), [1.0]);
    }

    #[test]
    fn retired_kinds_are_dropped() {
        let p = EditParams::from_json(
            r#"{"version":8,"modules":[{"kind":"blur","params":{"radius":3}},{"kind":"sharpen","params":{"amount":1}},{"kind":"exposure"}]}"#,
        )
        .unwrap();
        assert_eq!(kinds(&p), [ModuleKind::Exposure]);
        let p = EditParams::from_json(r#"{"version":2,"sharpen":{"amount":1},"blur":{"radius":2}}"#).unwrap();
        assert_eq!(kinds(&p), [ModuleKind::Exposure, ModuleKind::ColorCalibration, ModuleKind::Filmic]);
    }

    #[test]
    fn unknown_kinds_are_an_error() {
        assert!(EditParams::from_json(r#"{"version":3,"modules":[{"kind":"teleport"}]}"#).is_err());
        assert!(EditParams::from_json(r#"{"version":6,"modules":[{"kind":"whiteBalance"}]}"#).is_err());
    }

    #[test]
    fn v6_recipes_are_left_alone() {
        let p = EditParams::from_json(r#"{"version":6,"modules":[{"kind":"exposure"}]}"#).unwrap();
        assert_eq!(kinds(&p), [ModuleKind::Exposure]);
    }

    #[test]
    fn migrates_white_balance_to_calibration() {
        let p = EditParams::from_json(r#"{"version":5,"modules":[{"kind":"exposure"},{"kind":"filmic"}]}"#).unwrap();
        assert_eq!(p, default_without_balance());

        let p = EditParams::from_json(
            r#"{"version":5,"modules":[{"kind":"whiteBalance","params":{"warmth":0.4}},{"kind":"whiteBalance","enabled":false,"params":{"tint":1}},{"kind":"whiteBalance","params":{"tint":-0.2}}]}"#,
        )
        .unwrap();
        assert_eq!(kinds(&p), [ModuleKind::ColorCalibration]);
        let c = p.get::<ColorCalibration>().unwrap();
        assert_eq!((c.illuminant, c.normalize_red), (Illuminant::AsShot, false));
        // The same as warmth/tint gains in Rec.2020 after the white balance.
        let wb = |w: f32, t: f32| {
            let g = [(w * 0.5).exp2(), (-t * 0.35).exp2(), (-w * 0.5).exp2()];
            let y = crate::color::luminance(g);
            g.map(|v| v / y)
        };
        let (a, b) = (wb(0.4, 0.0), wb(0.0, -0.2));
        let gains = [0, 1, 2].map(|c| a[c] * b[c]);
        let mix = crate::ops::calibration::mix_for_rgb_gains(gains.map(f64::from));
        for (row, want) in [c.red, c.green, c.blue].iter().zip(mix) {
            for (got, want) in row.iter().zip(want) {
                assert!((*got as f64 - want).abs() < 2e-6, "{row:?}");
            }
        }

        let p = EditParams::from_json(r#"{"version":2,"whiteBalance":{"warmth":0.3}}"#).unwrap();
        assert_eq!(kinds(&p), [ModuleKind::Exposure, ModuleKind::ColorCalibration, ModuleKind::Filmic]);
        assert_ne!(p.get::<ColorCalibration>(), Some(&ColorCalibration::default()));
    }

    #[test]
    fn migrates_multiple_exposure_gain_to_balance_and_exposure() {
        let photo = serde_json::json!({ "sha256": "ab", "name": "" });
        let read =
            |modules: Value| EditParams::try_from(serde_json::json!({ "version": 8, "modules": modules })).unwrap();
        let exposures = |p: &EditParams| p.all::<Exposure>().map(|e| (e.ev, e.black)).collect::<Vec<_>>();
        // Into the first exposure, a plain gain.
        let p = read(serde_json::json!([
            { "kind": "multipleExposure", "params": { "photo": photo, "ev": -1 } },
            { "kind": "exposure", "params": { "ev": 0.7 } },
            { "kind": "exposure", "params": { "ev": 1, "black": 0.01 } },
        ]));
        assert_eq!(p.get::<MultipleExposure>().unwrap().balance, -1.0);
        assert_eq!(exposures(&p), vec![(0.2, 0.0), (1.0, 0.01)]);
        // One with a black offset (or a mask): an instance of its own before it.
        let p = read(serde_json::json!([
            { "kind": "multipleExposure", "params": { "photo": photo, "ev": 1, "balance": 0.5 } },
            { "kind": "exposure", "params": { "ev": 1, "black": 0.01 } },
        ]));
        assert_eq!(p.get::<MultipleExposure>().unwrap().balance, 1.5);
        assert_eq!(exposures(&p), vec![(0.5, 0.0), (1.0, 0.01)]);
        assert_eq!(
            p.modules.iter().find(|m| m.module.kind() == ModuleKind::Exposure).unwrap().label.as_deref(),
            Some("Multiple exposure")
        );
        // Switched off, or without a photo: it rendered nothing, the exposure stays.
        for m in [
            serde_json::json!({ "kind": "multipleExposure", "enabled": false, "params": { "photo": photo, "ev": 1 } }),
            serde_json::json!({ "kind": "multipleExposure", "params": { "photo": null, "ev": 1 } }),
        ] {
            let p = read(serde_json::json!([m, { "kind": "exposure", "params": { "ev": 0.7 } }]));
            assert_eq!(p.modules.iter().find_map(|m| MultipleExposure::get(&m.module)).unwrap().balance, 1.0);
            assert_eq!(exposures(&p), vec![(0.7, 0.0)]);
        }
        // Glow, between the two, sees the base brighter by half the gain taken off: its
        // threshold follows.
        let p = read(serde_json::json!([
            { "kind": "multipleExposure", "params": { "photo": photo, "blend": "additive", "ev": -5.8 } },
            { "kind": "glow", "params": { "threshold": 2.85 } },
            { "kind": "glow", "params": {} },
            { "kind": "exposure", "params": { "ev": 0.7 } },
        ]));
        assert_eq!(p.all::<Glow>().map(|g| g.threshold).collect::<Vec<_>>(), vec![5.75, 4.4]);
    }

    #[test]
    fn migrates_v2() {
        let p = EditParams::from_json(
            r#"{"version":2,"exposure":{"ev":1.5},"geometry":{"rotation":1},"filmic":{"enabled":false,"bleach":"extra"},"sharpen":{"amount":0}}"#,
        )
        .unwrap();
        assert_eq!(
            kinds(&p),
            [ModuleKind::Geometry, ModuleKind::Exposure, ModuleKind::ColorCalibration, ModuleKind::Filmic]
        );
        assert_eq!(p.get::<Geometry>().unwrap().rotation, 1);
        assert_eq!(p.get::<Exposure>(), Some(&Exposure { ev: 0.8, black: 0.0 }));
        assert_eq!(p.exposure_push, 0.7);
        assert_eq!(p.get::<Filmic>(), None);
        let filmic = &p.modules[3];
        assert!(!filmic.enabled);
        assert_eq!(Filmic::get(&filmic.module).unwrap().bleach, Bleach::Extra);
    }

    #[test]
    fn migrates_filmic_latitude_to_toe_and_shoulder() {
        let filmic = |json: &str| EditParams::from_json(json).unwrap().get::<Filmic>().cloned().unwrap();
        let f = filmic(r#"{"version":3,"modules":[{"kind":"filmic","params":{"latitude":10,"balance":0}}]}"#);
        assert_eq!((f.toe, f.shoulder), (10.0, 10.0));
        let f = filmic(r#"{"version":3,"modules":[{"kind":"filmic","params":{"latitude":20,"balance":25}}]}"#);
        assert_eq!((f.toe, f.shoulder), (30.0, 10.0));
        let f = filmic(r#"{"version":2,"filmic":{"latitude":30}}"#);
        assert_eq!((f.toe, f.shoulder), (30.0, 30.0));
    }

    #[test]
    fn migrates_v4_curved_toe_and_shoulder() {
        let filmic = |json: &str| EditParams::from_json(json).unwrap().get::<Filmic>().cloned().unwrap();
        let f = filmic(r#"{"version":4,"modules":[{"kind":"filmic","params":{"toe":90,"shoulder":62.5}}]}"#);
        assert_eq!((f.toe, f.shoulder), (10.0, 37.5));
        let f = filmic(r#"{"version":5,"modules":[{"kind":"filmic","params":{"toe":90}}]}"#);
        assert_eq!((f.toe, f.shoulder), (90.0, 10.0));
    }

    #[test]
    fn masks_before_parts_are_migrated() {
        let p = EditParams::from_json(
            r#"{"version":9,"modules":[
                {"id":"source","kind":"exposure","mask":{"hue":[1,2,3,4]}},
                {"kind":"exposure","mask":{"drawn":[{"shape":"r","op":"union"},{"shape":"a","op":"exclusion"}],
                  "saturation":[0,1,2,3],"depth":[0.5,0.6,1,1],"invert":true}},
                {"kind":"exposure","mask":{"parts":[],"luminance":[0,1,2,3]}}],
              "shapes":{
                "a":{"type":"ellipse","center":[0.5,0.5],"radii":[0.1,0.1]},
                "r":{"type":"raster","source":"source","invert":true,"opacity":0.5}}}"#,
        )
        .unwrap();
        let mask = p.modules[1].mask.as_ref().unwrap();
        let raster = MaskPart {
            invert: true,
            opacity: 0.5,
            ..MaskPart::new(PartKind::Raster { source: "source".into() }, MaskOp::Union)
        };
        assert_eq!(
            mask.parts,
            [
                raster,
                MaskPart::shape("a", MaskOp::Exclusion),
                MaskPart::range(PartKind::Depth { range: [0.5, 0.6, 1.0, 1.0] }),
                MaskPart::range(PartKind::Saturation { range: [0.0, 1.0, 2.0, 3.0] }),
            ]
        );
        assert!(mask.invert);
        // The raster shape is gone from the shapes; a mask with parts keeps them only.
        assert_eq!(p.shapes.keys().collect::<Vec<_>>(), ["a"]);
        assert!(p.modules[2].mask.as_ref().unwrap().parts.is_empty());
        assert_eq!(p.version, CURRENT_VERSION);
    }

    #[test]
    fn masks_round_trip_and_normalize() {
        let p = EditParams::from_json(
            r#"{"version":6,"modules":[
                {"kind":"exposure","mask":{"drawn":[{"shape":"a"},{"shape":"gone","op":"difference"},{"shape":"b","op":"intersection"}],"luminance":[-2,-1,1,2],"feather":8}},
                {"kind":"exposure","mask":null},
                {"kind":"filmic","mask":{"drawn":[{"shape":"c"}]}}],
              "shapes":{
                "a":{"type":"ellipse","center":[0.5,0.5],"radii":[0.1,0.1]},
                "b":{"type":"gradient","anchor":[0.5,0.5]},
                "c":{"type":"ellipse","center":[0.1,0.1],"radii":[0.1,0.1]}}}"#,
        )
        .unwrap();
        let mask = p.modules[0].mask.as_ref().unwrap();
        // Migrated to parts: the shapes in order, then the range, intersected. Parts
        // without their shape go; the rest keeps its defaults.
        assert_eq!(
            mask.parts,
            [
                MaskPart::shape("a", MaskOp::Union),
                MaskPart::shape("b", MaskOp::Intersection),
                MaskPart::range(PartKind::Luminance { range: [-2.0, -1.0, 1.0, 2.0] }),
            ]
        );
        assert_eq!((mask.feather, mask.edge_aware, mask.opacity), (8.0, true, 1.0));
        assert_eq!(p.modules[1].mask, None);
        // Filmic can't be masked: its mask goes, and so does the shape only it used.
        assert_eq!(p.modules[2].mask, None);
        assert_eq!(p.shapes.keys().collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(p.shape_refs().collect::<Vec<_>>(), ["a", "b"]);

        let json = serde_json::to_value(&p).unwrap();
        assert!(json["modules"][1].get("mask").is_none(), "left out when absent");
        assert_eq!(
            json["modules"][0]["mask"]["parts"][1],
            serde_json::json!({ "kind": "shape", "shape": "b", "op": "intersection", "invert": false, "opacity": 1.0 })
        );
        assert!(json["modules"][0]["mask"].get("drawn").is_none());
        assert_eq!(EditParams::from_json(&json.to_string()).unwrap(), p);
    }

    #[test]
    fn tone_curve_reads_partial_json() {
        let p = EditParams::from_json(
            r#"{"version":6,"modules":[{"kind":"toneCurve","params":{"channels":"independent","preserveColors":"max","green":[0,0,0,0,0.5,0,0,0,0]}}]}"#,
        )
        .unwrap();
        let t = p.get::<ToneCurve>().unwrap();
        assert_eq!(
            (t.channels, t.preserve_colors, t.rgb, t.green[4]),
            (CurveChannels::Independent, RgbNorm::Max, [0.0; TONE_CURVE_NODES], 0.5)
        );
        assert!(!t.is_identity());
        assert_eq!(t.strength, 1.0, "full strength when absent");
        assert!(ToneCurve { strength: 0.0, ..t.clone() }.is_identity());
        assert!(
            EditParams::from_json(r#"{"version":6,"modules":[{"kind":"toneCurve","params":{"rgb":[1,2]}}]}"#).is_err()
        );
    }

    #[test]
    fn luts_come_after_filmic_and_list_their_ids() {
        let p = EditParams::from_json(
            r#"{"version":6,"modules":[
                {"kind":"lut","params":{"lut":{"id":"b","name":"Vivid"},"interpolation":"pyramid"}},
                {"kind":"lut","params":{"lut":{"id":"a"}}},
                {"kind":"lut","params":{}},
                {"kind":"lut","enabled":false,"params":{"lut":{"id":"c","name":"Off"}}},
                {"kind":"lut","params":{"lut":{"id":"b","name":"Vivid again"}},"mask":{"opacity":0.5,"blend":"softLight"}},
                {"kind":"filmic"}]}"#,
        )
        .unwrap();
        assert_eq!(
            kinds(&p),
            [ModuleKind::Filmic, ModuleKind::Lut, ModuleKind::Lut, ModuleKind::Lut, ModuleKind::Lut, ModuleKind::Lut]
        );
        let lut = p.get::<Lut>().unwrap();
        assert_eq!(
            (lut.lut.as_ref().unwrap().name.as_str(), lut.interpolation),
            ("Vivid", crate::ops::clut::Interpolation::Pyramid)
        );
        assert_eq!(
            p.all::<Lut>().nth(1).unwrap().lut,
            Some(LutRef { id: "a".into(), name: String::new(), path: None })
        );
        assert_eq!(p.all::<Lut>().nth(2).unwrap().lut, None);
        assert_eq!(p.lut_ids(), ["b", "a"]);
        // Maskable, with a blend mode; filmic isn't.
        let masked = p.modules.last().unwrap().mask.as_ref().unwrap();
        assert_eq!((masked.opacity, masked.blend, masked.blend_fulcrum), (0.5, BlendMode::SoftLight, 0.0));
        assert_eq!(p.modules.iter().filter(|m| m.mask.is_some()).count(), 1);

        let json = serde_json::to_value(&p).unwrap();
        assert_eq!(
            json["modules"][3]["params"],
            serde_json::json!({ "lut": null, "interpolation": "tetrahedral", "strength": 1.0 })
        );
        assert_eq!(EditParams::from_json(&json.to_string()).unwrap(), p);
    }

    #[test]
    fn mixers_stored_without_log_mix_keep_rendering_as_they_did() {
        let p = EditParams::from_json(
            r#"{"version": 8, "modules": [
                {"kind": "colorCalibration", "params": {"red": [1, 0, 0]}},
                {"kind": "colorCalibration", "params": {"red": [0.8, 0.2, 0]}},
                {"kind": "colorCalibration", "params": {"red": [0.8, 0.2, 0], "logMix": 0.5}},
                {"kind": "colorBalance", "params": {
                    "shadows": {"temperature": 4500},
                    "midtones": {"green": [0.1, 0.9, 0]},
                    "highlights": {}
                }}
            ]}"#,
        )
        .unwrap();
        let calibration: Vec<f32> = p.all::<ColorCalibration>().map(|c| c.log_mix).collect();
        assert_eq!(calibration, [1.0, 0.0, 0.5]);
        let balance = p.get::<ColorBalance>().unwrap();
        assert_eq!(balance.mixers().map(|m| m.log_mix), [1.0, 0.0, 1.0]);
        // New ones mix in log.
        assert_eq!((ColorCalibration::default().log_mix, ToneMixer::default().log_mix), (1.0, 1.0));
        // Folded white balance (before v6) mixes as it did.
        assert_eq!(ColorCalibration::from_white_balance(&[(0.3, 0.0)]).log_mix, 0.0);
    }

    #[test]
    fn migrates_color_and_shadows_highlights_to_color_balance() {
        let p = EditParams::from_json(
            r#"{"version":6,"modules":[
                {"id":"pop","label":"pop","kind":"color","params":{"saturation":0.4,"vibrance":-0.2},"mask":{"opacity":0.5}},
                {"kind":"shadowsHighlights","enabled":false,"params":{"shadows":0.3,"highlights":-2}},
                {"kind":"color","params":"junk"}]}"#,
        )
        .unwrap();
        assert_eq!(kinds(&p), [ModuleKind::ColorBalance; 3]);
        let [a, b, c] = [0, 1, 2].map(|i| ColorBalance::get(&p.modules[i].module).unwrap().clone());
        assert_eq!((a.chroma, a.vibrance), ([0.4; 3], -0.2));
        assert_eq!(
            (p.modules[0].id.as_str(), p.modules[0].label.as_deref(), p.modules[0].mask.as_ref().map(|m| m.opacity)),
            ("pop", Some("pop"), Some(0.5))
        );
        assert_eq!((b.brilliance, p.modules[1].enabled), ([0.3, 0.0, -1.0], false));
        assert_eq!(c, ColorBalance::from_color(0.0, 0.0));
        // Migrated instances keep the ranges they were made with.
        assert_eq!((c.fulcrum, c.midtones_range, c.shadows_falloff), (0.0, 4.0, 2.0));

        let p =
            EditParams::from_json(r#"{"version":2,"color":{"vibrance":0.2},"shadowsHighlights":{"highlights":-0.4}}"#)
                .unwrap();
        let balances: Vec<_> = p.all::<ColorBalance>().collect();
        assert_eq!(balances, [&ColorBalance::from_color(0.0, 0.2), &ColorBalance::from_shadows_highlights(0.0, -0.4)]);
        // v7 recipes have no such kinds.
        assert!(EditParams::from_json(r#"{"version":7,"modules":[{"kind":"color"}]}"#).is_err());
    }

    #[test]
    fn folds_v7_global_grading_into_the_ranges() {
        let p = EditParams::from_json(
            r#"{"version":7,"modules":[{"kind":"colorBalance","params":{
                "chroma":[0.1,0.2,0,-0.3],"saturation":[1.5,0.5,0,-2],"brilliance":[0.2,0.1,0.3]}}]}"#,
        )
        .unwrap();
        let b = p.get::<ColorBalance>().unwrap();
        let close = |a: [f32; 3], e: [f32; 3]| a.iter().zip(e).all(|(a, e)| (a - e).abs() < 1e-6);
        assert!(close(b.chroma, [0.3, 0.1, -0.2]), "{:?}", b.chroma);
        // Each clamped to ±1 first, as v7 rendered them.
        assert!(close(b.saturation, [1.5, 1.0, 0.0]), "{:?}", b.saturation);
        // Already three: as they are.
        assert!(close(b.brilliance, [0.2, 0.1, 0.3]));
        assert!(
            EditParams::from_json(r#"{"version":8,"modules":[{"kind":"colorBalance","params":{"chroma":[0,0]}}]}"#)
                .is_err()
        );
    }

    #[test]
    fn v8_recipes_hand_their_push_to_the_recipe() {
        let read =
            |modules: Value| EditParams::try_from(serde_json::json!({ "version": 8, "modules": modules })).unwrap();
        let filmic = serde_json::json!({ "kind": "filmic" });
        let exposures = |p: &EditParams| {
            p.modules.iter().filter_map(|m| Exposure::get(&m.module).map(|e| (e.ev, e.black))).collect::<Vec<_>>()
        };
        // The first exposure, on and unmasked, of a RAW recipe (one with filmic, even off).
        let p = read(serde_json::json!([
            { "kind": "exposure", "params": { "ev": 1.23 } },
            { "kind": "exposure", "params": { "ev": 0.5 } },
            { "kind": "filmic", "enabled": false },
        ]));
        assert_eq!((p.exposure_push, exposures(&p)), (0.7, vec![(0.53, 0.0), (0.5, 0.0)]));
        // Without `ev`, it had the push.
        let p = read(serde_json::json!([{ "kind": "exposure", "params": {} }, filmic]));
        assert_eq!((p.exposure_push, exposures(&p)), (0.7, vec![(0.0, 0.0)]));
        // Off, masked, or not a RAW recipe: as it was, without a push.
        let mask = serde_json::json!({ "luminance": [0.0, 0.1, 0.5, 0.6] });
        for modules in [
            serde_json::json!([{ "kind": "exposure", "enabled": false, "params": { "ev": 1.0 } }, filmic]),
            serde_json::json!([{ "kind": "exposure", "params": { "ev": 1.0 }, "mask": mask }, filmic]),
            serde_json::json!([{ "kind": "exposure", "params": { "ev": 1.0 } }]),
        ] {
            let p = read(modules);
            assert_eq!((p.exposure_push, exposures(&p)[0]), (0.0, (1.0, 0.0)));
        }
        // v9 recipes are read as they are.
        let p = EditParams::try_from(serde_json::json!({
            "version": 9, "exposurePush": 0.7, "modules": [{ "kind": "exposure", "params": { "ev": 0.2 } }, filmic],
        }))
        .unwrap();
        assert_eq!((p.exposure_push, exposures(&p)), (0.7, vec![(0.2, 0.0)]));
        assert!(serde_json::to_string(&p).unwrap().contains(r#""exposurePush":0.7"#));
        assert!(
            !serde_json::to_string(&EditParams::default_for(&PhotoMetadata {
                image_format: Some("jpeg".into()),
                ..Default::default()
            }))
            .unwrap()
            .contains("exposurePush")
        );
    }

    #[test]
    fn migrates_v1() {
        let p = EditParams::from_json(r#"{"version":1,"exposure":{"ev":1.0},"toneMap":{"contrast":2}}"#).unwrap();
        assert_eq!(p.get::<Exposure>().unwrap().ev, 0.3);
        assert_eq!(p.exposure_push, 0.7);
        assert_eq!(p.get::<Filmic>(), Some(&Filmic::default()));
    }
}
