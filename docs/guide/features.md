# Features

What RAWtisserie does, in more detail than the README. Keys are listed in
[Keyboard shortcuts](keyboard-shortcuts.md).

RAWtisserie opens RAW files and JPEG, PNG, TIFF and WebP images. Originals are never
modified: edits are saved as a history of recipes, and the photo is developed from them
each time.

## Library

### Importing

- Pick or drop files, whole folders (walked through) or a memory card. Imports keep going
  while you browse.
- Every import is reviewed first. Files already in the library, or in the trash, are
  recognised by name, size and date and skipped without being uploaded.
- Tags, rating and colour label are read from the files' XMP/IPTC metadata and `.xmp`
  sidecars.
- Edits made in darktable or Ansel can come along from their sidecars; the developer
  reports how each of their modules was carried over. darktable duplicates become
  versions.
- The review proposes collections for the new photos, from their capture dates.

### Organising

- **Collections**: where photos come from, as a tree of folders.
- **Versions**: each photo can have several (like darktable's duplicates), each with its
  own rating, flags, labels and edit history.
- **Rating, flags and labels**: 0–5 stars, pick or reject, and colour labels.
- **Tags**: hierarchical (People › Alice), counted under their parents. They are managed
  from the Tags filter: rename, move, merge or delete them everywhere at once, and give
  them keyboard shortcuts (single keys or sequences). A tag can be made before any photo
  has it; once it has had photos, it goes when the last one loses it (or is deleted from
  the trash), unless it has a shortcut.
- **Tag redirects**: a rename or a deletion can leave a redirect behind, so the old name
  arriving again (in imported files' metadata, from another instance) becomes the new one,
  or is dropped. They're listed, removed and made by hand from the Tags filter's header.
- **Metadata**: capture details can be corrected.
- **Trash**: deleted photos go to the trash first, and can be restored from there. It
  shows what the library shows of a photo (labels, tags, collection), read-only, and
  what moved it there: you in the app, or an agent by its connection's name. A tag or
  collection shows the trash's photos with it, or the library's from its menu.

### Finding

- **Search** finds the words in file names, titles, descriptions, tags, collections,
  cameras and lenses, and photos that look like what they describe: "a cat on a sofa",
  "snow", "un gâteau d'anniversaire" (any language). Photos with the words come first,
  then those the description fits best. `tag:`, `file:`, `camera:`, `lens:` or
  `collection:` search one field only (`tag:"New York"`, quoted when it has spaces).
  New photos can be searched by description a few seconds after their preview is made.
  A search starts afresh: the other filters go, the order is back to best match and the
  grid to the top (add filters afterwards to narrow it).
- Filter by camera, lens, ISO, focal length, aperture, file format (all RAW files, all
  images, or some formats), date, collection, rating range, flags, labels and tags. Tags can be combined: all of them, any of them, or excluded (from a tag's menu).
- Save filters to come back to them.
- Sort by capture date (the default), import, last edit, rating or file name, by best
  match while searching (the default then), or shuffle (**Random**:
  the order stays put while you browse, page after page and in the loupe; the shuffle
  button beside it reshuffles).
- The address has the filters and, when one photo is selected, that photo: bookmark it
  to come back to it (agents give such links too).
- Ctrl/⌘+A selects everything the filters match, not only the photos loaded on screen.

### Culling

- Rate, flag, label and delete from the keyboard, in the grid or in a full-window loupe.
- A photo you change stays where it is, in the grid as in the loupe, even when it no
  longer matches the filters (reject one while showing the unflagged ones): **Apply
  filters**, in the header, hides those.
- The loupe zooms to 100 %, and can advance to the next photo after each rating.
- Where each photo is in focus is measured on import: Alt/Option+`F` greys the photo and draws its edges in green,
  the sharper the more opaque, to tell at a glance whether the focus landed on the eye.
  The developer shows it too.
- Opened on a few selected photos, the loupe goes through those only, and `C` shows up
  to 10 of them side by side, with their focus too (Alt/Option+`F`).
- Going to the developer and back keeps the filters, scroll position and selection (and
  the loupe, if it was open).

### Working on many photos

- Apply a preset or style to a whole selection.
- Copy a photo's edits (all of them, or the modules you pick) and paste them onto others. A copy also goes to
  the system clipboard, so it pastes into another tab, or another server's library.
- Export a single photo or a selection, up to 1,000 photos at a time (above 100, the app
  asks first: exports run in the browser tab, and take a while).
- Send photos, or your whole library, to another RAWtisserie instance, or pull from one
  (with a token made there that allows it: a laptop takes what changed on a server it can
  reach, which can't reach the laptop). Kept in step, an instance is pulled from and sent
  to every five minutes (or now, with Sync now), and the trash may follow too. A photo sent again
  updates its copy there, keeping what was changed there since (a tag added there, a new
  rating); a copy sent back updates the photo it came from. Each sending also takes along
  what changed in your presets and styles, LUTs, tags (kept without photos, shortcuts,
  redirects: a tag renamed here, leaving a redirect, is renamed there too) and saved
  searches since the last one, and removes there what you removed here. What goes is set
  per instance (Edit… in its row's menu in Settings, where an instance that moved to
  another address, or a new token from there, is edited too, keeping what was sent there).

### Sharing

- Share a selection with other accounts of your instance, or with a link anyone can open
  without an account (with an expiry date if you like). Select everything under filters
  (Ctrl+A), a collection say, and the share follows them: photos added later are shared
  too. Photos you move to the trash leave it at once.
- People see the photos as your current edits render them, and can filter, sort and
  look at them in the loupe, but change nothing. Their location isn't shown.
- Give the original files, and they can also open photos in the developer and export
  them, one or a selection from the library: nothing they do there is saved. The files keep everything the camera recorded,
  location included.
- Settings › Sharing lists your shares (who they're for, when they last opened them,
  links to rename or revoke) and those shared with you. Shares are renamed there too.

## Developer

### The workspace

- A film roll of the library's current photos along the bottom.
- The image sits on a neutral grey surround, with an ISO 12646 colour-assessment frame,
  and display and sensor clipping indicators.
- Zoom with the mouse wheel or a touchpad pinch (fit to 800 %), middle click for 100 %
  at the pointer, and drag to pan.
- Distraction-free: hold `H` (or the status bar's eye button) to hide everything but the
  image, which stays where it is; a short press keeps it hidden until pressed again.
- On a wide-gamut (Display P3) screen, in Chrome, Edge or Safari, the image is developed
  for P3: colours past sRGB that an export to a wide colour space keeps show too.
  Library previews stay sRGB. The status bar's screen button chooses between P3 and sRGB
  (P3 only where the browser and the screen support it), kept on the device.
- Scopes: waveform (the channels or luminance), RGB parade and vectorscope.
- A colour picker that follows the pointer, with pins to keep samples in place. The
  scopes and the picker's values are sRGB's, whatever the screen.
- Every change goes into the history, saved as you work, and any entry can be gone back to.
  Its menu compresses it to one entry per module, or resets it to the photo as imported.
- Compare the edit with an earlier entry of its history (the original included) or with
  another version of the photo, side by side or split.
- Fast mode: the photo opens from a lighter copy of its
  RAW file (a few MB) that edits the same way (a multiple exposure blends in its photo's
  copy too). On a phone, the high-res file comes when you ask
  (the status bar's cloud), to export or to denoise (focus areas show either way: they're
  measured from the original when it's uploaded). On a computer,
  Automatic opens the copy first and downloads the high-res file behind it, unless your
  downloads have been quick enough to open it directly; an instance running on your own
  computer (`localhost`) opens high-res files directly. Choose when
  it's used from the same menu: Automatic, Always or Never.
- A spotlight (Ctrl/⌘+P or Ctrl/⌘+K, experimental) to jump to any slider, or apply a preset or a style, by typing a few letters.
- Speed edit: hold or tap a key (Q exposure, W contrast, E saturation, R white balance…) and drive its slider with the mouse or the wheel. Keys can be changed and added in Settings › Keyboard, where speed edit can be switched off (it is by default on touch screens). See [Keyboard shortcuts](keyboard-shortcuts.md).

### Modules

Most of these are ports of [Ansel](https://ansel.photos)'s modules; the
[module notes](../MODULES.md) say how they differ.

**Lens and framing**

- Lens correction from the camera's embedded data (Sony) or lensfun's database, applied
  to new photos automatically.
- Rotation, flip, straightening and cropping.
- Perspective correction, fitted to detected or drawn guide lines.

**Exposure and tones**

- Exposure, from the camera's: at 0, a RAW file looks as exposed (with the small push RAW
  files need, built in). A new photo starts with whatever exposure compensation the
  camera was set to, taken back: a photo shot at −0.3 EV starts at +0.3 EV.
- Filmic tone mapping, with its AgX colour science. Its auto-tune, which a new photo
  starts with, keeps the default white and black and widens them only where the photo
  goes past them, so fog and dim rooms keep their soft shadows; Max range fits them to
  the photo's brightest and darkest values instead.
- Tones: a tone curve, which can also work as a tone equalizer that preserves local
  contrast.

**Colour**

- Colour calibration: white balance by chromatic adaptation (detected, or picked from
  an area that should be neutral), gamut compression and a channel mixer.
- Colour balance: chroma, saturation and brilliance by tonal range, and split-toning,
  with a strength up to 200 %. Its film looks change colour without touching contrast:
  Portrait 400, Consumer negative, Slide, Tungsten 800, Faded print, and experimental
  ones (Cross-processed, Purple foliage, Redscale).
- Log mixing, in colour calibration's and colour balance's mixers (on by default): mixes
  the channels in proportion to their own level, as film layers act on one another, so
  saturated colours keep their purity. Colour
  calibration's mixer has a strength up to 200 % too.
- Colour primaries: shift control colours' hue, saturation and brightness. They start as
  the six primaries and secondaries; move them, remove them, add more (up to twelve), or
  pick one from the photo (an orange, a skin tone) with the pipette. The 8 colors preset
  adds orange and purple. Hue contrast pushes the hues on either side of a colour away
  from it, or pulls them in; its split makes the hues right beside it part.
- Creative 3D LUTs: a few built-in film looks, or your own `.cube` and Hald CLUT PNG
  files, previewed as you hover them, at the strength you choose.

**Detail and effects**

- Raw denoise, by a neural network (Ansel's), before demosaicing: on the graphics card
  where the browser allows it (WebGPU), dozens of times faster than on the processor.
- Diffuse or sharpen: lens deblur, local contrast, dehaze, denoise, highlight
  inpainting and softening.
- Contrast equalizer: contrast and denoise by detail size.
- Glow: bloom, halation and diffusion-filter looks.
- With WebGPU, diffuse, the contrast equalizer and round glows run on the graphics card
  too, and their sliders render the full-size image as you drag.
- If the image looks wrong with your graphics card, switch it off: click the render time
  in the status bar.
- Film grain: black and white or colour, from the size, number and layers of the film's
  crystals (Ansel's model), sized against the photo (smaller exports show it scaled down)
  or the output (the same grain at every export size).
- Multiple exposure: blend another photo into this one (added, averaged, or the lighter or
  darker of the two, with a soft transition), balance their exposures, and turn or mirror it.
  A mask keeps the other photo to part of this one (its ranges read this photo).

**Retouch and masks**

- Retouch: heal, clone, fill, blur or inpaint spots (inpaint fills a small spot from what
  surrounds it, with no source to pick).
- Masks on most modules, as a list of parts combined in order: drawn shapes (ellipses,
  gradients, paths, brush strokes), ranges of luminance, saturation, hue or a channel
  (picked from the image with a click or a rectangle), the depth, the sky, another
  module's mask.
  Each part adds to the parts above it, keeps only where they overlap, subtracts or
  excludes, and can be inverted or faded on its own; the whole mask has feathering that
  follows edges, opacity and blend modes.
- Masks by depth: a range of the photo's distance from the camera, from near to far, to
  darken a background or warm a foreground. The depth is estimated by a neural network
  the first time a mask asks for it, in the browser when it has WebGPU (a second or two,
  once its model is downloaded), else on the server (a few seconds), then kept with the
  photo.
- Masks by sky: how surely each part of the photo is sky, to darken or recolour it, or,
  inverted, everything but it. The range grows or shrinks it through its soft edges
  (branches, mist, a skyline). Estimated by another neural network as the depth is, in
  about a second.
- Glow and diffuse can mask their source instead: the light (or what diffuses) comes from
  the masked part only and spreads past its edge, for bloom and halos around a subject.

A module can be used more than once in a recipe, each instance with its own settings and
mask.

### Presets and styles

- Module presets, built-in and your own, for a whole module or part of one (colour
  calibration's mixer, for example).
- With Shift, a module preset goes onto a new instance of its module rather than the one
  it's picked from: the built-in **Vignette** exposure preset darkens the edges without
  touching the photo's exposure.
- Styles: a set of modules to apply to other photos, appended or replacing per module.
  A built-in **Vignette** style adds that vignette as a new exposure instance.
- Auto-tunes asked for by a preset or style run when it's applied.

### Export

- JPEG, or 16-bit PNG or TIFF.
- sRGB, Display P3, Adobe RGB or Rec.2020, with the ICC profile.
- A chosen size, optional output sharpening, a frame (border, aspect ratio, a line
  around the photo), EXIF/XMP metadata and a file name pattern.
- Export presets are kept per user, next to built-in ones: Instagram portrait (4:5), square and story (9:16), web, full-size JPEG, A4 print and a 16-bit TIFF archive.

## Anywhere

- **In the browser**: photos are developed in your browser, by a WebAssembly build of the
  pipeline. The server runs the same build to render the library's previews from your
  saved edits.
- **Without an account**: `/develop` opens files locally; nothing is uploaded.
- **On a phone**: the library and settings work on small screens. The developer needs a
  larger one for now.
- **With an agent**: an AI agent (Claude Code, any MCP client) can search, curate and
  edit your library through its MCP server, with a token that allows what you choose. See
  [Agents](agents.md).
- **Self-hosting**: sign-up by invitation, storage quotas per user, and originals stored
  on disk or in an S3-compatible bucket. See [Deployment](../DEPLOYMENT.md).
