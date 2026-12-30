# RAWtisserie — notes for contributors

See README.md for commands, docs/ARCHITECTURE.md for the architecture overview and
docs/MODULES.md for the image modules. User-facing docs (the seed of a future
documentation site) are in docs/guide/.

- Never give time estimates for work (days, weeks, "an afternoon"): they don't match how
  long agentic work actually takes. Size it in t-shirt sizes instead (S, M, L, XL), as the
  roadmap does.
- **Edit params exist twice**: `crates/pipeline/src/params.rs` (source of truth) and
  `packages/pipeline/src/params.ts`. Change both together. `npm test -w @rawtisserie/pipeline`
  asserts the defaults match (it needs a fresh `npm run build:wasm`).
- **Photo metadata** is mirrored the same way: `crates/pipeline/src/metadata.rs` ↔
  `packages/pipeline/src/metadata.ts`. So are **drawn shapes** (`shapes.rs` ↔ `shapes.ts`)
  and the sensor mapping (`geometry::SensorMapping` ↔ `toSensor`/`fromSensor`), the
  export frame (`frame.rs` ↔ `frame.ts`, layout compared in `frame.test.ts`), and export
  options and metadata (`export/` ↔ `export.ts`; `export.test.ts` checks Rust reads them
  back unchanged). Saved export settings are `ExportSettings` (TS only), normalised by
  `normalizeExportSettings` on the server and in the app.
- Shapes live in the recipe's top-level `shapes` (absent when empty), in normalised sensor
  coordinates; lengths are fractions of the sensor's shorter side. `normalize` drops
  spots and mask shape parts without their shape, and shapes nothing uses, in both
  languages. Anything new that refers to shapes must be counted in Rust's `shape_refs`
  and TS's `paramShapeRefs`/`mapShapeRefs` (module parameters) or
  `maskShapeRefs`/`mapMaskShapeRefs` (an instance's mask), or its shapes get dropped.
  Presets and styles carry the shapes they use and rename them on apply through those.
  A raster part (`{kind: 'raster', source}`, roadmap 4.15; a raster shape before v10)
  is another instance's mask as it applies it, in the output frame. A mask with one is
  combined after its sources' masks (`mask::RasterParts`: in the detail pass, or
  `PointMask::Raster`), and sources are kept for it (`DetailStep::source`,
  `PointMask::Source`); only instances before it count. Styles name sources among their
  instances `style-<index>` (`withRasterSources`, through `mapRasterSources`).
- Masks (`ops/mask.rs`, `params::Mask` ↔ `Mask` in TS, mirrored like the params): an
  instance's optional `mask`, absent from the JSON when there's none, kept only on
  `ModuleKind::maskable` kinds (`MASKABLE_KINDS`). A mask is a list of parts (roadmap
  4.22: `MaskPart`, a shape, a range, a photo map (depth, sky) or a raster, each with its op, invert and
  opacity), combined in order; the UI is that list (`MaskEditor.tsx`, the overlay's items
  being the parts). Placed parts (shapes, maps, rasters) are spatial: cached per slot
  (`MasksKey`, by the resolved shapes and feather), as one plane or in segments
  (`Drawn::segments`, ids `segment_id`). A mask splits (`Mask::splits`) when its ranges
  follow the placed parts and only intersect, with one plain saturation and hue part at
  most; one that doesn't, or has ranges and a feather (`Mask::feathers_whole`), is
  computed whole with the spatial stages, on the module's input (`Selection`;
  `PointMasksKey`: the point modules before it). Both keys must stay in
  `is_spatial_cached`, or the pool renders stale planes. The planes travel with the
  spatial image (`Developer::spatial`, wasm `spatialMaskIds`/`spatialMaskRows`). Other
  ranges, invert and opacity are per pixel (`MaskStage`, in the point pass). With a GPU,
  a mask that splits, feathered whole, is measured there (`next_mask_job` → `GpuPointPass.measureMask`
  → `provide_mask`, matched by `mask_key`, which must cover what its input depends on;
  `MaskJob::measure_on_cpu` is the reference) and feathered on the CPU. A masked
  step leaves the fixed chain for `Chain::Steps`; keep both fast (`examples/bench.rs`
  has mask cases). A mask also carries the blend mode (`ops/blend.rs`): scene-referred
  before filmic (fulcrum = the neutral value), on encoded sRGB for LUTs. LUT masks are
  measured on filmic's input, and only uniform LUTs (no shapes, no ranges) may be baked
  into filmic's table (`point::bakeable`). Glow and diffuse may mask their source instead
  (`Mask::source`, `SOURCE_MASK_KINDS`): the detail pass measures every step's mask
  before running it. Multiple exposure's mask is made on the base, in the sensor frame
  (`multiple_exposure::LayerMask`, ranges on this photo alone): it's in `Layer::key`, out
  of `drawn_masks`, never a raster source, and its views read `Developer::on_base`.
- An instance may carry `autoTune: true` (filmic and tone curve only, both languages):
  a preset or style asked for its auto-tune, not run yet. The default recipe's filmic
  has it: a new image's first history entry (`AUTO_RECIPE_LABEL`) is that recipe
  resolved; a version's original (history at 0) is `originalEditParams`, unresolved. Renderers ignore it; whoever
  has the image resolves it with `resolveAutoTunes` (`autoTune.ts`) at `AUTO_TUNE_SIZE`:
  the developer on commit and on open, the server's render worker (writing the entry
  back) and zoom worker. Measures must stay pure functions of (recipe, image).
- The tone curve ("Tones" in the UI) is also the tone equalizer: with `preserveDetail` it
  reads an EIGF-smoothed mask. Its statistics are computed like masks feathered whole
  (`PointMask::Tones` in `PointMasksKey`) from samples of its input, and travel as two
  planes (`tone_curve::plane_ids`) that the point pass blends with the pixel.
- After changing Rust code used from JS, run `npm run build:wasm` (output is gitignored).
- Commits go through Prettier and rustfmt (`.githooks/pre-commit`, set up by `npm install`'s
  `prepare`; `rustup component add rustfmt clippy`, settings in `rustfmt.toml`):
  staged files are formatted and staged again; one that also has unstaged changes stops
  the commit if what's staged isn't formatted. Commits with Rust also run clippy
  (warnings as errors; workspace lints in `Cargo.toml`). Silence a finding with an
  `#[allow]` saying why, never by changing ported upstream code to please it. Commits
  with TypeScript run oxlint on those files (`npm run lint`, `.oxlintrc.json`: ESLint's
  rules, type-aware ones included, since typescript-eslint can't load TypeScript 7):
  silence a finding with `// eslint-disable-next-line rule -- why`; unused ones fail.
  CI checks all four on everything. Formatting and autofix commits go into
  `.git-blame-ignore-revs`. The browser checks (`npm run test:browser -w @rawtisserie/web`,
  every `perf/*.check.ts`) run in CI too.
- After pushing to `main`, follow its CI run (`gh run watch`, `.github/workflows/ci.yml`)
  until the Deploy job is done, and check that https://rawtisserie.com answers. A failure
  is yours to fix (or, if it isn't the push's, to report); say how it ended either way.
- A commit that fixes a GitHub issue says so with a closing keyword (`Fixes #N`, `Closes #N`
  for a feature), not a bare `(#N)`: GitHub closes the issue once it's on `main`. Work only
  recorded in the roadmap mentions `#N` without one. `/housekeeping`
  (`.claude/skills/housekeeping/`) goes through open issues and `NOTES.md`.
- rawler (RAW decoding) is patched from our fork (`[patch.crates-io]` in `Cargo.toml`,
  tag `rawtisserie/rawler-0.8.0-wasm` of thibautRe/dnglab; upstream PR
  dnglab/dnglab#960): something that works natively can still fail in
  wasm32-unknown-unknown (`std::time::Instant` panics there).
  `packages/pipeline/src/goldenRaws.test.ts` decodes every golden RAW through the wasm
  build. When upgrading rawler, drop the patch if a release has the fix, or tag a new one.
- Deleting from the library moves versions to the trash (`versions.trashed_at`,
  `photos/trash.ts`); only the trash deletes rows and files. Anything that reads
  versions for the library must leave trashed ones out (`whereClause`, `findVersion`
  do; the trash's own routes and the render queue don't). The trash page reuses the
  library's grid, selection (`useGridSelection`) and loupe: keep them working without
  editing (`Loupe`'s `onChange`/`onDevelop` and `PhotoGrid`'s `onOpen` are optional).
  It shows the info panel's tags, collection and labels read-only (`TagList`,
  `CollectionName` with `showIn`), filters by `tag` and `collection` (`TrashQuery`), and
  says what trashed a version (`trashed_via`: the app, or an agent by its connection's
  name, `request.actingAgent` from the MCP server's `Api`). A new way to trash versions
  sets it too; restoring clears it.
- Imports (`library/imports.ts`) live outside the pages, so they survive navigation:
  files are hashed in the browser and checked (`POST /api/photos/check`) before upload,
  versions get the import's id (`import_id`, the library's `?import=` filter), and an
  original deleted for good leaves only its hash in `deleted_originals`, so it's skipped
  unless uploaded with `allowDeleted`, as is a file whose versions are all in the trash
  (taken anyway, it gets a new version). The upload route checks all of it again.
  Every import is reviewed first (`ImportReview`): `findKnown` asks by name, size and
  modification time (`photos.file_modified_at`), without hashing; files it finds in the
  library or the trash are skipped without being read, hashed or sent. The review also reads
  tags, rating and label from the files' XMP/IPTC and `.xmp` sidecars (`fileTags.ts`; a
  RAW file also gets its JPEG's), sent with the upload for the new version. The app uploads in
  chunks (`photos/uploads.ts`: `/api/uploads`, resumable, taken in by `ingestReceived`
  like `POST /api/photos`, which stays for single requests). A deploy mid-import fails
  nothing: the app retries an unreachable server (no answer, 502/503/504: `isUnreachable`)
  for as long as it lasts, and says it's waiting; `complete` keeps the upload until the
  file is taken in, and answers a resent one by its hash (`madeBy`). Keep both.
- Tags are paths, levels separated by `|` (`People|Alice`, shown People › Alice; `lib/tags.ts`
  ↔ server `photos/tags.ts`), counted under their ancestors (filters, the tree's counts,
  `TAG_LEVELS`; exports write each level to `dc:subject` and the paths to
  `lr:hierarchicalSubject`). Tags are managed from the library's Tags filter (`library/TagTree.tsx`, each row's menu;
  the tag manager page it replaced redirects there): its editor (`TagEditor.tsx`) sets a
  tag's path, missing levels created with it, and shortcut; it renames, moves, merges and deletes
  across every version, trashed ones included, the tags under it too (`/api/tags/batch` does
  many in order, all or nothing, with a dry run: agents' tag tools go through it); `user_tags` holds
  tags no photo has yet and the tags' shortcuts. A tag goes with its last photo (unless it
  has a shortcut): whatever takes tags off versions, or deletes versions, goes through
  `keepingEmptied` or `dropEmptied` (`photos/tags.ts`). Anything that stores tag names must
  follow a rename there (saved filters do: `filter_presets`, `followTagRename`, in `tag`,
  `notTag` and `tagAny`; so does the library's address, `useTagManagement`). Tags arriving from
  elsewhere (an upload's files, a transfer) go through the user's redirects
  (`tag_redirects`, `redirectTags`, roadmap 8.19), which renames and deletions may leave
  and keep final (`followRedirects`): a new way for tags to arrive goes through them. Tag filters (roadmap 8.12) group picked tags by parent, all or any
  (`tagAny`), and exclude (`notTag`) except under picked ones: `library/tagFilter.ts` ↔
  server `photos/query.ts` (`tagConditions`). Tag shortcuts (`useTagShortcuts`, `lib/keys.ts`) may be sequences
  (Ctrl+Alt+O, Ctrl+Alt+A), matched by physical key (`code`); they listen first (capture)
  and, while a sequence goes on, its keys do nothing else. A new app shortcut must go
  into `reservedPress`'s lists, or a tag's could hide it.
- Edits from darktable and Ansel (roadmap 8.15) are imported from sidecars at import only:
  the review reads them (`fileTags.ts`), the version keeps the sidecar's text
  (`versions.imported_edits`, in `SentVersion` too), and `startingHistory`
  (`importedEdits.ts`) makes the entry `importLabel(app)` after the starting one, in the
  render worker, the zoom worker and the developer alike (a pure function of the text and
  the photo, like the report the developer shows while that entry is current). Their
  modules are C structs read by `darktable/struct.ts` layouts copied from upstream
  (compare with it, as for the Ansel ports); a translator per module (`darktable/modules.ts`)
  decides our kinds it covers, and every enabled module of theirs lands in the report.
  darktable's duplicates (`NAME_01.ARW.xmp`, `duplicatesOf`) become more versions of the
  photo (`uploads.duplicates`). Their LUTs are referred to by name and path (`LutRef.path`,
  `id` empty) until the user has a LUT of that name: `resolveLutRefs`, at import and by
  the server when a LUT is added or renamed (`resolveImportedLuts`, in place, re-rendered).
- Collections (roadmap 8.14) are where photos come from, a tree like folders
  (`collections`, `photos.collection_id`: per photo, its versions with it; server
  `photos/collections.ts` ↔ `lib/collections.ts`). Names are unique among siblings and never
  have `|` (kept free to separate levels one day: refused when typed, `-` from files), so
  a path of names finds one: uploads and transfers (`SentVersion.collection`) name theirs
  and `collectionAt` makes what's missing. The filter (`collection`: ids, each with those
  under it, or `none`) is in `whereClause`. Anything new that creates photos decides
  their collection. The import review sorts new photos (`importCollections.ts`, capture
  times read in the browser by `captureTime.ts`, since the server learns them only when
  it renders); the sidebar's block (`CollectionFilter.tsx`) never scrolls on its own.
- Search by description (roadmap 8.16, `apps/server/src/embeddings/`): each version's
  thumbnail is embedded by SigLIP 2 (onnxruntime-node, models in `models/embeddings`,
  `scripts/fetch-embedding-models.sh`) into `version_embeddings` (pgvector; the database
  image is `deploy/db`, Alpine with pgvector built in), in the background after each
  render (`EmbeddingQueue`, told by the render queue). The library's `q` runs the text
  search and the description search together (`parseSearch`: `tag:`, `file:`… search one
  field). `whereClause`, `listClause` and `targetClause` are async (a search embeds its
  text first): always await them, since a promise left in a `sql` template type-checks.
  The `relevance` sort (the default; newest first without a search) reads the search
  `whereClause` made, so build the where before `orderBy`. Without the models, searches
  match text only. A new model is a new `EMBEDDING_MODEL`: every version is embedded again.
- Library actions on a selection take a `Target` (roadmap 8.13): ids, or `{ filter, except }`
  when Ctrl+A selected everything the filters match (`useGridSelection`'s `target()`).
  Server routes resolve it with `targetClause` (`photos/query.ts`) in their own query; a
  new bulk action must too, or it only reaches the photos loaded. Work done in the browser
  per photo gets the ids from `/api/versions/ids`. Above `LARGE_SELECTION` (200) actions
  ask first (`useConfirmLarge`). Photos an action changes stay listed, as in the loupe,
  until the user applies the filters again: `keepListed` before the change (the list is
  then read through `POST /api/versions/list` with `keep`, and targets carry it). A new
  action that changes photos from the library keeps them too.
- The API's shapes live in `packages/api` (`@rawtisserie/api`), imported by both apps: the
  web app's hooks type their requests with them, and the server's DTOs (`versionDto`,
  `adminUserDto`, `transferDto`…) and handlers declare them as return types, so a field
  renamed on one side fails `typecheck` on the other. Dates are sent as ISO strings
  (`.toISOString()`, never a `Date` left for JSON). What the web sends is checked against
  the routes' zod schemas at compile time (`Fits` in `photos/query.ts`): add one for a new
  request type. A new response shape goes there, not in either app.
- Sending to another instance (`apps/server/src/transfer/`): the sender's server posts
  `SentVersion`s (`protocol.ts`) to the receiver's `/api/transfer/…`, authorised by an
  access token that can only add. Anything new a version carries (a column, a photo
  correction) must go into `SentVersion` (`feed.ts`, and `update` on the receiving side),
  and into the change triggers' column lists (`versions_changed`, `photos_changed`:
  migration 00052), or it won't travel; a change the other side can't read bumps `PROTOCOL`. What a version shares
  (`SentVersion.patch`, its collection) is merged, not replaced (roadmap 8.24,
  `transfer/merge.ts`): against what both sides last agreed on (`versions.origin_patch`,
  `sent_versions.patch`), a field changed on the receiving side since keeps its value.
  A copy sent back home updates its version (`SentVersion.home`). Settings follow each
  transfer (`transfer/settings.ts`: presets, LUTs, kept tags, redirects, saved searches,
  removals too, per connection's `sync`, remembered in `sent_settings`): a new kind of
  user setting gets a `SettingKind` there and a receiving route, or it never travels.
  Pulling (`transfer/pull.ts`, `pull` tokens) reads the other side's feed (versions past
  `versions.change_seq`, settings, originals) and takes it through this side's own
  receiving routes in-process (an `asUser` pass), so both directions merge the same way;
  a link (`remote_instances.link`) pulls then sends on a timer (`TransferRunner.links`).
  Receiving the same thing again changes nothing (no history splice, no render), or links
  would echo. Requests to other instances go through `remoteFetch`, which refuses private
  addresses.
- The MCP server (roadmap 8.17, `apps/server/src/mcp/`) serves the library to agents at
  `/mcp`, for access tokens with agent scopes (`TOKEN_SCOPES`: `transfer` and `pull`
  tokens are for other instances only, `tokenUser(request, scope)`). Its tools never query the database:
  they call the app's routes in-process as the token's user (`Api`, `app.inject` with an
  `asUser` pass), so a route's checks and limits apply to them too; a new tool wraps a
  route, in its domain's file (`mcp/tools/`: tags, collections, masks…, sharing
  `tools/common.ts`). Its scope decides whether it's registered. Parity with the app: every `/api/`
  route says in its config whether agents get it (`config: { mcp: agents('tool', …) }`,
  or `notForAgents('why')`: `mcp/exposure.ts`), or the server won't start; `parity.test.ts`
  checks the tools named exist and every tool has a route. Tools take the routes' own
  schemas (`PhotoFilters`, `LIBRARY_SORTS`, `VersionPatch`, `BulkPatchFields`: a new
  filter, sort or field reaches agents unchanged; `agentFields` makes what JSON Schema
  can't describe text, and every tool's schema is checked as clients get it). What only
  the browser does over general routes (copy and paste through the history route) has no
  route to declare: give it a tool, or note why not, as you build it. `describe_module` reads
  `ModuleParams` from `params.ts` (`mcp/modules.ts`): keep each parameter's comment
  saying its meaning, unit and range, as agents edit from it. Agents mask in the frame
  they see (fractions of it), converted to sensor shapes by `mcp/masks.ts` through the
  recipe's `SensorMapping` (`GET /api/versions/:id/frame`); a new shape type gets a
  conversion both ways there. What they see and measure comes from the zoom worker
  (`/api/versions/:id/view`: the developer's mask overlays, `MaskView`;
  `/api/versions/:id/measure`: `Developer::mask_measures`, which must measure as
  `MaskStage` does; `/sharpness` and `/view`'s `focus`: the focus map, whose overlay
  curve `FOCUS_ALPHA` the loupe shares).
  Clients sign in with OAuth 2.1 (`apps/server/src/oauth/`, our own authorization
  server): a connection is an `access_tokens` row with a `client_id`, an hour's access
  token (`tokenAccess` checks `expires_at`) and a rotated refresh token. Its endpoints use
  no cookie, so they're exempt from the cross-origin check in `app.ts`; the consent page
  is the app's `/oauth/authorize`. The developer follows edits made elsewhere
  (`useAutosave`'s `follow`): a new way to change a version's history must bump its
  `revision`, or an open developer won't see it.
  Agents import (roadmap 8.21: `start_import`, `finish_import`) through the app's chunked
  uploads: an upload started with `link` answers an address (`/api/upload-links/:token`,
  `uploadLinkRoutes`, hashed in `uploads.link_hash`, expiring) that authorises by itself
  and takes the whole file in one PUT, for the agent's `curl`; `imports.agent_name` says
  which agent. `merge_photos` (8.20, `photos/merge.ts`, `POST /api/versions/merge`) merges
  an image into the RAW of the same capture and trashes it; `uploads.replaces` merges a
  RAW over a version once it's in: its version keeps it (`versions.merge_from`, cleared
  by the merge; local, not in `SentVersion`) until its first render reads its capture
  time, and any `finish_import` of the import merges what's ready (`GET /api/uploads`'
  `merges`). `finish_import` stops taking files in after `TAKE_IN_MS` and answers by
  `FINISH_MS` (clients time out): what's left waits for the next call. Merging refuses anything but an image into a RAW of the same camera
  within a second (`refusal`): keep that check, agents rely on it.
  Tools answer links into the app (`appLinks`): the library's address has its filters and,
  when one photo is selected, `selected` (`useSelectedInAddress`; not a filter, kept out
  of `useLibrarySearch`'s search), which a link opens on (`/api/versions/position`).
- Sharing (roadmap 8.18, `apps/server/src/shares/`): a share is a search of its owner's
  library (`shares.query`, copied when made, following tag renames:
  `followTagRenameInShares`) and an audience (accounts, or links stored hashed). Its
  audience reads through `/api/shared/:key` (the share's id signed in, or a link's
  token), read-only, through a `Scope` (`{ ownerId, within }`): `whereClause` takes one,
  and the library's reads (`photos/library.ts`: lists, position, facets, collections,
  renders) serve both one's own library and shares. A new library read goes there and
  gets a shared route, and `shares/scope.test.ts` (on `TEST_DATABASE_URL`)
  must call it with photos outside the share: it lists every `/api/shared/:key` route.
  Through a share there's no location (`sharedVersionDto`), history is whole (as stored),
  and originals and LUT tables are served only if the share gives originals and a recipe
  in it uses them (any history entry). Tags, rating, flag, colour label and collection
  show only if the share says so (`show_metadata`): otherwise `Scope.hideMetadata` leaves
  the audience's filters, search and sort by them out in `whereClause`/`listSort`, and
  facets and DTOs carry none; a new filter or field of curation or filing joins
  `METADATA_FILTERS` or `UNFILED`, and the app hides it without `LibraryAccess.metadata`. In the app, `LibraryScope`
  (`lib/libraryScope.tsx`) points the library's read hooks at a share (`scopedKey` keeps
  its cache apart); the library view is saved per scope (`savedLibraryView(path)`). A
  share opens in the library's own page and panels (`SharedLayout`), and what may be done
  there is `LibraryAccess` (`lib/libraryAccess.tsx`: `edit`, `originals`): components
  leave out what they can't do (inputs, menu items, shortcuts) rather than a page of
  their own, so the layout stays. Something new in the library that changes photos
  checks `edit`. An owner changes a share's filters from the library
  (`EDIT_SHARE_PARAM` in the address, kept when filters change; `ShareFiltersBar`).
- Exports on the server (roadmap M6, admins only: `requireAdmin`): `exports/server.ts`
  runs `exports`/`export_items` jobs one photo at a time on its worker (`exports/worker.ts`,
  the wasm `renderExport` as the browser's export, raw denoise included), files under
  `exports/<id>/<position>` in the object store, swept after `SERVER_EXPORT_HOURS`, outside
  the quota. What an export writes and names files by (`photoExportInfo`,
  `photoFilenameFields`, `uniqueName`) is in `@rawtisserie/api`, shared by both sides. The
  app follows them (`export/serverExports.ts`) and fetches each file as soon as it's made,
  before its Save or Share, since a share sheet opens only right on a tap. Agents get `export_photos`/`get_export`
  (admin tokens), with an address per export that authorises by itself (`link_hash`).
- The terms of service and the privacy policy (`apps/web/src/legal/`, `/terms` and
  `/privacy`) say what rawtisserie.com keeps, where, for how long and who receives it.
  A change to any of that (a new kind of data, a third party, a retention, a cookie)
  updates `privacy.md` and `LEGAL_UPDATED` in the same commit.
- Users delete their account from Settings (`DELETE /api/account`, `accounts/deletion.ts`):
  rows go by the database's cascade from `users`, files by `deleteAccount`. Anything new
  a user owns must go with it: a table referencing `users` cascades, and a file in the
  object store is deleted there (`deletion.test.ts`, on `TEST_DATABASE_URL`).
- Storage quotas count original files only (`accounts/quota.ts`); anything new that
  stores user files must decide whether it counts, and check `fits` before storing.
  Admin-only routes use `requireAdmin` (and the page checks `isAdmin` too).
- Limits against unintended use are in `apps/server/src/limits.ts`: rate limits (per user,
  per address signed out; a route's own with `config.rateLimit`) and how many of each thing
  a user may keep (`MAX_COUNT`, `checkCount`). Anything new a user can create (a table of
  their own rows, files outside the quota) gets a count there; check it on every path that
  creates one (transfers too).
- Library renders are AVIF, encoded by `sharp` (native) in the render worker from wasm's
  `renderFinal`; `versions.render_format` says what a version's stored renders are
  (older ones stay JPEG until rendered again), so build keys with `renderKey(…, format)`.
  Loupe tiles stay JPEG. sharp is imported by the render queue on the main thread too,
  before any worker: keep it that way, workers stop when idle.
- Renders that fail are retried by the queue (`render/queue.ts`): after `RETRY_DELAYS_MS`,
  then by each new build on start (`config.revision`, the image's commit), so a failure
  never needs a re-render by hand. A new way for a render to fail goes through `fail`,
  not straight to `render_status = 'failed'`.
- Files (originals, renders, uploaded LUTs) go through the object store
  (`apps/server/src/storage/`: local disk or S3, by key), never `fs` directly, so both
  work; worker threads use it too. Uploads in progress stay on local disk.
- A file the server reads at run time (data in `packages/pipeline`, models, the web
  app) must be in the production image: `apps/server/src/scripts/check-image.ts`, run
  as the image's last build step, reads each the way the server does. Add what you add
  to it, or the image builds without it and production fails (lensfun's database did).
- `docs/DEPLOYMENT.md` has the deployment diagram and what CI (`.github/workflows/ci.yml`)
  runs. Update it with any change to what runs in production, where it stores things, or
  how it's built and checked.
- The server runs TypeScript directly with Node's type stripping (no build step): use
  `.ts` import extensions, `import type` for types, and no enums/namespaces/parameter
  properties (`erasableSyntaxOnly`).
- Server tests run without `.env`. Importing `db.ts` is fine: `config.databaseUrl` is read
  and the pool (`db`, a proxy) created on first use. So don't read required settings at
  module load, and keep what tests call off the database, unless the test needs one:
  then it runs on `TEST_DATABASE_URL` (CI's Postgres service; skipped without it), sets
  `DATABASE_URL` from it before importing anything that reaches `db.ts`, migrates
  (`migrate(db)`), and makes and deletes its own users' rows, as `shares/scope.test.ts`
  does, since locally it may be the development database.
- DB schema changes: add a new numbered SQL file in `apps/server/migrations/` (never edit
  applied ones), then `npm run db:schema -w @rawtisserie/server` to regenerate the types.
  The generated files are post-processed by `src/scripts/fix-generated-types.ts`.
- Library data model: `photos` (the file, EXIF, metadata corrections) → `versions`
  (curation, render state, `history_end`/`revision`) → `history_entries` (full recipe
  snapshots). The library lists versions; a web `Photo` is a version (`id` = version id,
  `photoId` = the file). Renders are keyed by version id.
- Looks (`lib/documentLook.ts`): the app is dark or light by the device's setting (Settings'
  Appearance, `localStorage`, the system's by default; `index.html` applies it before
  drawing). Both are neutral greys as far from middle grey either way (panels #444 and
  #aaa), so the eye doesn't misjudge exposure and saturation; `LOOK_COLORS` has them. The
  entry pages (landing, sign-in, sign-up: `EntryLayout`; legal pages) keep warmer looks of
  their own in each mode, `deep` and `paper` (`useEntryLook()`, classes and `_deep`/`_paper`
  in tokens), which the server's landing page starts in too (`landingHtml`). Pages ask for a
  look with `useDocumentLook`; between a mode's two looks the colours fade (registered
  `@property`s), and the page the app opens on starts in its own. Use semantic tokens, never
  fixed colours that assume a mode (`white`, `whiteAlpha` text, `#1b1a19`): only what sits
  over a photo may. A token that differs between looks goes into `LOOK_COLORS`. `/ui`
  shows every look (`?mode=`).
- Chakra UI v3: in semantic tokens, declare `_light` before `_dark`. Chakra emits the
  condition blocks in first-seen order, and the `.dark` block must come last to win.
- The pipeline is scene-referred linear Rec.2020 until tone mapping; spatial parameters
  are in full-resolution pixels and get scaled by the render scale. Tone mapping lands
  in the output space: sRGB for previews, the export's (`output::ColorSpace`) for
  exports (`PointOps::for_space`, `FilmicStage::for_space`), and the screen's for the
  developer (`develop/displaySpace.ts`: Display P3 on a wide-gamut screen, when the
  browser can tag an image P3, unless sRGB is chosen in the status bar). It's set on the developer and the pool's renderers
  (`set_display`, kept by `PointOpsCache::emptied`) and sent with each render; its
  bitmaps are tagged with it. Firefox drops a bitmap's colour space and calls no screen
  P3: there frames are shown through WebGL (`develop/presentCanvas.ts`, chosen by
  browser, forced on by `test:present`), P3 offered but not the default; a new canvas
  showing the developer's frames goes through its `drawBitmap`. The picker's values
  (`PixelSample::display`) and the scopes (`srgbSamples`) stay sRGB. The server never sets it.
- Retouch runs on the base (or region patch) in place: `Retouched` keeps what each spot
  overwrote and restores it when the spots change, and `GeometryKey::retouch` is the
  spots' hash. A region's patch must cover what the spots touching it read
  (`retouch::needed`); `tests/regions.rs` checks it.
- `Developer` caches intermediate images (base → geometry → diffuse/equalizer/glow) keyed by the
  parameters that affect them. A new spatial/geometry parameter must go into the
  matching cache key in `pipeline.rs`, or edits won't invalidate the cache:
  `tests/cache_keys.rs` changes each value of the golden recipes, one at a time, and
  fails if a developer that had rendered the recipe renders it differently from a fresh
  one (a new parameter is covered once a golden recipe holds it). Per-pixel
  operations belong in `ops/point.rs` (`PointOps`), which re-runs on every render. Keep
  it cheap: precompute in `PointOps::new` and use lookup tables, not `powf`/`exp` per pixel.
- Geometry (`ops/geometry.rs`) maps output pixels to the base through a homography
  (`Mapping`, `wx`/`wy` the projective terms), built from `ops/perspective.rs`'s warp
  and framing. Without perspective and with the default auto-crop it takes the old
  affine path, bit for bit: keep it that way, or golden images move. The warp is built
  at whatever resolution the frame is (the full sensor for `SensorMapping`, the binned
  base for renders): its parameters must be relative (the focal length is a multiple
  of the long side), or renders and guides disagree. `tests/perspective.rs` checks it.
- Zoomed-in views render a region (`RenderSize::with_region`) from a patch of the base.
  Spatial stages that read neighbours must report how far (`reach`, or the equalizer's
  `margin`) so the region gets that margin, and size-dependent choices must use the whole frame, not the region
  (see `equalizer::apply_in_frame`), and work reduced in cells must align them on the frame
  (`GlowOp::apply` takes the image's origin). `tests/regions.rs` checks regions match the whole render.
  The library's culling loupe uses region renders too: 100 % tiles rendered on the server
  (`render/zoom.ts`, one worker keeping the last RAW decoded).
- Measure with `cargo run --release --example bench -- photo.ARW 2400`.
- Interactive renders of colour/tone edits run on a worker pool (`develop/pointPool.ts`):
  the pipeline worker checks `Developer::is_spatial_cached` and sends each pool worker a
  strip of the spatial image, re-sent when its id (`spatial_image_id`) changes. The GPU
  also takes a draft whose image alone is cached (`is_spatial_image_cached`): the planes
  over it are made again, and it re-uploads the image only when `spatial_ids`' image id
  changes. So the
  spatial cache keys must be complete (see above), or the pool renders a stale image.
  `PointRenderer` must give exactly what `Developer::render` does (`tests/point_strips.rs`).
  Point-op caches live in `PointOpsCache`, shared by both. Detail steps can be computed
  elsewhere: before a render the pipeline worker takes `Developer::next_detail_job`s and
  hands back their outputs (`provide_diffuse`, `provide_equalizer`, `provide_glow`),
  which the render then uses. They're matched by `step_key` (geometry key, frame, padded
  region, steps up to it): it must cover everything a step's input depends on, or a
  render picks up a stale one. The interactive developer also keeps each pass's step
  outputs but the last by it (`keep_detail_steps`, off for exports and the server), so a
  drag of a later step starts from them. Diffuse steps go to the pool split by channel without a
  GPU (`tests/diffuse_jobs.rs` checks it's the same render). With `gpu`, the GPU takes
  them first (WebGPU compute, roadmap 2.8: `develop/gpu/diffuse.ts`), and the contrast
  equalizer's, round glows' and film grain's too (`gpu/equalizer.ts`, `gpu/glow.ts`,
  `gpu/grain.ts`; streaks and motion glows sum in f64 and stay on the CPU; grain's tile is
  simulated on the CPU, the GPU blurs and samples it). Their shaders mirror only the
  per-pixel arithmetic, from what Rust compiles (`DiffuseOp::gpu`, `equalizer::gpu`,
  `GlowOp::gpu`, `GrainOp::gpu`): a change to that arithmetic changes them too.
  `tests/gpu_detail_jobs.rs` runs the equalizer's, glow's and grain's shaders written in Rust and
  requires the developer's render; `test:gpu-diffuse` and `test:gpu-detail` in
  `apps/web` require the CPU's bytes on SwiftShader. Their outputs are used as they are,
  exports included: a level off at most on a GPU that fuses multiply-adds (two where
  steps stack), which no photo shows (the same goes for every GPU stage: the server may
  run them too, once it has a GPU). A drag whose detail steps the GPU all takes, the
  geometry cached (`is_detail_offloadable`), renders full size rather than a draft. Pool size is capped at 4: more
  workers starve the main thread on hyperthreaded laptops. Findings and dead ends are in
  `docs/PERFORMANCE.md`; read it before another performance pass.
- The point pass also runs on the GPU (roadmap 2.8, `develop/gpu/`), ahead of the pool,
  when `ops::point::gpu::GpuPass::new` covers the compiled `PointOps` (and
  `gpu::refusal`, checked before compiling, lets it). The shader (`gpu/shader.ts`) takes
  everything precomputed from `GpuPass`'s description and tables, never the recipe, and
  mirrors only the per-pixel arithmetic in Rust's order and fast maths (`log2_fast`…):
  a change to a covered stage's per-pixel code changes it there too, and a stage newly
  covered gets parity cases in `perf/gpu/parity.ts`, one per part. Compilers fold
  constants Rust doesn't (`x / 3.0`, `x * (1.0 / y)`): such constants come in as
  uniforms (`docs/PERFORMANCE.md` has how to find which). Every sampler a program
  declares is set on every bind (`UNUSED_UNIT`, `UNUSED_UINT3D_UNIT` when unused), and a
  program has at most 16 (Metal's limit): 1D tables go into the shared `u_f32`/`u_rgb`
  textures at an offset (`BindContext.rows`), never a sampler of their own; a program past
  the GPU's limit renders on the CPU. `npm run test:gpu -w @rawtisserie/web`
  requires the CPU's bytes on SwiftShader (CI) and one level at most on a GPU
  (`ANGLE=metal`), on the photo and on synthetic pixels (`renderOnCpu`), which reach the
  gamut's edges. A constant Rust computes (`180.0 / PI`) comes from Rust, never retyped
  as a literal. Filmic runs exactly when it has no table (its drags) or a pixel is past
  it. Overlays that read an instance's input (mask, tone curve view, colour balance
  range) are a second draw (`Developer::gpu_overlay`), mirroring `paint_overlays`' views:
  a change to one there changes it in `shader.ts`' `OVERLAY` too (cases in `parity.ts`).
  Creative LUTs run there too (`LOOKS`, sRGB and Display P3 only), mirroring
  `encode_chunk`: Display P3 after LUTs is the one case allowed a level off (`powf`).
  Frames aren't read back: the last draw (`gpu/present.ts`) paints clipping, mirroring
  `clipping::paint_region` from `clipping::gpu_json`, into the context's canvas, handed
  to the page as an `ImageBitmap`; the scope reads back only its samples. A change to
  clipping's painting changes it there too (`clipping: ` cases in `parity.ts`, which
  read every case's bitmap too). What the GPU can't paint (another recipe's overlays,
  refused ones) reads the frame back and paints on the CPU. A driver may still get the shader
  wrong silently: each kind of pass is checked against the CPU on a few pixels before
  its first frame (`gpu/check.ts`), and the GPU left for good if it's off. A number that
  chooses a branch of the shader goes into its `SWITCHES`, or that branch isn't checked.
  `scripts/gpu-diagnosis.ts` makes a page to open on a computer that gets it wrong
  (`perf/gpu/diagnosis/`), which CI runs on Windows too (`gpu-windows.yml`): it edits the
  shader's source by text (`VARIANTS`), so a line changed there may need changing here. The developer re-renders at up to 60 frames a
  second then: `useRenderLoop` presents frames placed like the shown one without a
  React commit (`present`), keep it that way.
- Any module folds to its header by its title (`Module`'s `fold`, `InstanceView.folded`;
  null: as by default). By default, one that's off with its default settings and no
  mask, and Lens correction always, is folded (unfolded by switching it on, by Crop and Guides, by being
  added as an instance, or by the spotlight: `revealed`). Folded, its controls
  stay in the page, hidden, for the spotlight to find: a button that must stay at hand
  goes in the header (`Actions`, as Geometry's crop and guides). Browser checks that
  use a folded module's controls open it first.
- The spotlight (roadmap 2.6, a prototype: `develop/Spotlight.tsx`) knows every slider
  of the module panel from `develop/panelCatalog.ts` (`SPOTLIGHT_SLIDERS`, with the tabs
  and folds each is on): a slider added, renamed or moved in a module's controls (`modulePanel/modules/`) goes there
  too: `panelCatalog.test.ts` fails for one missing, and `npm run test:spotlight -w
@rawtisserie/web` focuses each one, failing for one misplaced. Presets and styles are entries too,
  previewed and applied through `DeveloperView`'s style preview (`onSpotlightApply`), as
  their menus do: a new way to apply one should match there.
- The developer's main thread must stay idle during a drag: Chakra's style resolution is
  what's expensive, not the pixels. Sections of `ModulePanel` and the other panels are
  memoised. A module's controls are a component of their own (`modulePanel/modules/`):
  they read in render only their editor and the props `sections` passes them, which are
  the section's deps, so they can't show anything stale; handlers read the rest through
  `usePanel()` (`modulePanel/panel.ts`). A new value shown needs a prop, not a read of
  `latest`. Elsewhere, `Section` deps must list everything its content reads. Handlers go
  through `latest`/`useStableCallback` so they never see an old recipe. `ParamSlider`
  ignores its handlers when comparing props: give it a new `key` if it gets rebound. Check with
  `npm run test:perf -w @rawtisserie/web` (slider drags in a real browser, with budgets).
  `npm run test:sliders -w @rawtisserie/web` checks `ParamSlider`'s pointer handling and
  commits against the slider library, in a browser too. Run it after changing either.
  `npm run test:library -w @rawtisserie/web` goes between the library and the developer (API
  mocked): run it after changing what they share (`library/libraryView.ts`, the film roll),
  or the library export (`export/`; it exports a golden RAW, skipped without them).
- The library's developer opens before its photo is in (`DeveloperView`'s `loading`):
  metadata from the server's `exif` until decoded, panels `inert` and shortcuts off,
  and the backend wrapped in a `GatedBackend` whose calls that read the photo wait for
  it (the worker may still hold the film roll's previous photo). A new backend method
  that reads the photo goes through the gate too.
- When WebAssembly traps (out of memory, a panic), the pipeline worker posts `crashed` and
  `LocalRenderBackend` starts another one, opening the photo again as last opened
  (`Opened`); calls in flight fail with a `PipelineCrash` (the render loop retries once).
  State the worker holds must come back after that: sent again on demand (LUTs, other
  photos, denoise models), or replayed in `crashed`. A worker catch that goes on without
  an error calls `rethrowTrap` first. In a browser: `npm run test:crash -w @rawtisserie/web`.
- The colour picker (roadmap 2.7): the page sends the pointer's place (and the pipette's
  pins, kept in sensor coordinates) to the pipeline worker (`pointer`/`pins`), which reads
  the pixel between messages and after each render with `Developer::sample`
  (`pipeline/sample.rs`): one pixel of the cached spatial image through the point modules,
  and nothing when that cache is cold (it must never render). Samples land in a store
  (`picker.ts`) that only the markers and the readout subscribe to, so the developer and
  its memoised panels don't render on pointer moves. A new module with a graph of the
  image marks it through `ModuleRead` (Rust) and `useModuleReads`. The worker samples
  between messages, and warms the shown view's cache only when idle (`sampleAt`).
  Picking from the image (a mask's ranges, calibration's neutral area: `PickOverlay`,
  `ShapeUi.pick`) reads an area of an instance's input with `Developer::module_input_in`,
  on what's shown (the worker's `pickPlace`); a new thing to pick is a `PickTool` kind. In a
  browser: `npm run test:picker -w @rawtisserie/web`.
- Speed edit (roadmap 2.6, `develop/speedEdit.ts`, gesture in `useSpeedEdit.ts`): a key
  (physical, `code`) held or tapped drives a slider with the mouse's moves or wheel, never
  capturing the pointer. What a key can drive is `SPEED_TARGETS`: its slider's spec comes
  from `modulePanel/sliderSpecs.ts`, which the module's controls spread too, so both show
  the same slider, and the controls tag that slider with its `speedTarget`, which shows
  the key there (`speedKeys.ts`); its writes start from the instance's values when the gesture began. It
  drives the first instance without a mask (or the kind's future one). It listens first
  (window, capture), so a new single-key shortcut of the developer goes into
  `DEVELOPER_KEYS`, or a binding could take it unawares. Keys, layout and whether it's on are kept on the
  device (Settings › Keyboard; off by default on touch screens): off, it shows no keys and
  takes none (`activeBindings`). In a browser: `npm run test:speed -w @rawtisserie/web`.
- Compare (roadmap M5, `develop/compare.ts`): the developer renders a second recipe, a
  history entry or another version with the edited one's lens and geometry instances
  (`FRAMING_KINDS`, `compareRecipe`), in its own pane whose stage the zoom moves too
  (`useZoom`'s `mirror`). Its renders are flagged `compare`, so the picker and raw denoise
  keep following the edited image: a new kind of secondary render must be flagged too.
  A new framing module kind goes into `FRAMING_KINDS`. In a browser: `npm run test:compare -w @rawtisserie/web`.
- Drawing shapes (`develop/ShapeOverlay.tsx`): the path tool's draft lives in the overlay
  (pointer moves re-render it, not the developer); its bar is portalled to the mode bars' place
  (`bar`: the bottom of the controls, above them on phones), Apply, Enter and Esc close the path and leave the tool (so does any other way out, Compare included: only Cancel drops it), and while the tool is on
  Ctrl/⌘+Z undoes its nodes (none left: it leaves the tool), not the history. The
  compared image gets a read-only copy (`readOnly`, in an `inert` element). The overlay
  is in its own layer over the stage (`shapeStage`, moved by `useZoom`'s `followers`), not
  clipped with the image: shapes reach past it, over assessment's frame too. While shapes
  are edited it stays mounted, `hidden` when something else is over the image, so leaving
  the tool still keeps the path. Modes that take the image's clicks (crop, guides, a
  drawing tool, picking, the pins' pipette: `MODES` in `DeveloperView`) are one at a time:
  entering one leaves the others, keeping what they did; a new one goes there, and shows a
  `ModeBar` below the image. In a browser: `npm run test:shapes -w @rawtisserie/web`.
- Phones (roadmap 10.1): below `md` (`useNarrow`, `lib/useNarrow.ts`) the library and the
  trash put their side panels in `PanelDrawer`s, a tap opens the loupe and a long press
  selects (`longPress.ts`; closing the loupe doesn't select there). The loupe's
  `details` (the info panel) sit below the photo there, which stays selected while shown,
  and Back closes it (`useBackCloses`: an entry of the history while it's open). Layout-only changes
  go in responsive style props; touch targets are `{ base: 'sm', md: '2xs' }`. A new
  side panel or toolbar must work at 390 px: `test:library` has a phone case.
  The developer on phones (roadmap 10.2, `usePhoneLayout`: portrait below `md`, landscape
  under 30em high) is one grid whose areas move (`LAYOUTS` in `DeveloperView`): the image
  above the controls, or beside them, up to half the screen and as much as its shape
  needs (`phoneImageTracks`); never mount the canvases again by layout. The
  header has Back and one menu: the scopes or the history in the controls' place
  (`PhonePanel`), and Styles and Compare as menus of their own opened under the header
  (`DetachedMenu`: submenus open beside their menu, off a phone's screen). Mode bars sit
  above the controls (the `mode` area, `ModeBarCompact`): a new mode's bar must fit 390 px
  there (comparing has one too on phones, below any other mode's). What Shift does in a menu also needs a way without a keyboard (the presets' and
  styles' +, `AppendButton`), and what shows on hover must show without it
  (`@media (hover: none)`). The status bar is `compact`. In a browser:
  `npm run test:phone -w @rawtisserie/web`. A finger on a slider scrolls the panel unless
  it goes sideways first (`ParamSlider`'s `followTouch`; then the drag is its until it
  lifts, even if the browser cancels the pointer; a quick tap on the track sets the
  value): a new control in the panel that takes drags must leave vertical scrolls to the
  panel too. The app installs on a home screen (10.3,
  `apps/web/appManifest.ts`): its manifest and icons are emitted under `/assets/`, since
  the server answers any other path with the app's page; a file the site needs at a
  fixed address elsewhere needs a server route.
- The landing page (roadmap M9, `landing/`): signed out, `/` (`pages/HomePage.tsx`) shows it
  when the server says so (`LANDING_PAGE`, in `GET /api/auth/config`), else the sign-in
  page; an address with a search (the library's filters, `selected`) always signs in first.
  Signed in, it's at `/home` (`LandingRoute`; nothing in the app links there), where the
  entry pages' logo leads (`useHomePath`).
  Its sections are `Section`s (a label, a heading, a lead, a visual beside or under them)
  and its lists `Points`: a new section uses them, not a layout of its own. Its demo
  (`Demo.tsx`) develops sample RAW files bundled from `landing/samples/`: DNGs binned down by
  `cargo run --release --example demo_raw -- photo.ARW out.dng 1800`, listed in
  `samples.ts` with their edit (AVIF), their version's geometry and a thumbnail of the
  demo's start (the default recipe, auto-tuned, in that geometry: `scripts/landing-thumbs.ts`,
  run again when the start changes). It loads nothing of the pipeline until scrolled
  near. It renders a sample again `WARM_FRAMES` times once it's in, then shows each frame's
  time and engine (`FrameTime`). It takes speed edit's keys (`demoSpeedEdit.ts`, the
  developer's gesture over its sliders: keep its rules in step with `useSpeedEdit`'s), the
  layout QWERTY or AZERTY as the visitor picks (`speedKeys.ts`, shared with the section's
  drawing, which copies `DEFAULT_BINDINGS`: change it with them). Its photos are
  versions in a link share of rawtisserie.com's library (`landing/handoff.ts`, `SHOWCASE`):
  the gallery opens them in the developer, and the demo continues there with its settings
  in the address (`?demo=`, the `DEMO_KINDS` modules, applied to the version's first entry
  by `withDemo`). A photo added there needs its version in that share (`showcase.ts`), and
  its photo as shot (`.before.avif`, the gallery's wipe: its recipe's framing alone, by
  `scripts/landing-befores.ts`). The Modules section's before/after pairs are showcase photos without one
  module (`moduleShows.ts`, rendered by `scripts/landing-modules.ts`): run it again when
  their edits change. Its screenshots are taken from rawtisserie.com, signed in, by
  `scripts/app-screenshots.mjs` (the phone's too): run it again when the app's look changes.
  What it says is checked against what production does: the FAQ's safety answers follow
  `docs/DISASTER-RECOVERY.md`, the speed figures `docs/PERFORMANCE.md` (`Stats`), and
  "Decentrawhat?" what transfers do today (8.10: a push to an instance one can reach, not
  yet a pull to a laptop, nor shares between instances): change it with the facts. The
  public developer (`/develop`) offers the samples too, by address (`/develop?sample=`,
  `landing/sampleFile.ts`): their originals through that share on rawtisserie.com, the
  binned DNGs elsewhere, with the demo's start. Unlike the app (dark), the landing page follows the
  system's light or dark mode (`lib/documentLook.ts`), so use semantic tokens there. The
  server sends a signed-out visit to `/` the page marked `data-landing`, in the system's
  mode (`apps/server/src/landingPage.ts`), and `HomePage` then shows it without asking
  the API: keep `index.html`'s `<html>` element as `landingHtml` expects it. In a browser: `npm run test:landing -w @rawtisserie/web`.
- `/ui` (`pages/UiPage.tsx`) shows the UI's building blocks on one page, with static data
  and a dark/light toggle: add new shared components and patterns there. Fonts are tokens (`theme.ts`): `heading`, `body`, `label` (small uppercase
  labels) and `numeric` (values that change as you edit, with `tabular-nums`). `npm run test:ui -w @rawtisserie/web` renders it in every mode
  (`UI_SHOTS=dir` saves screenshots).
- Golden-image tests (`crates/pipeline/tests/golden.rs`) need `./scripts/fetch-golden-raws.sh`
  once. A change that moves the output fails them; if it's intended, re-bless with
  `GOLDEN_UPDATE=1 cargo test --release -p rawtisserie-pipeline --test golden` and say
  why in the commit. Pipeline refactors and optimisations must keep them passing as is.
- `ops/filmic.rs` is a port of Ansel's `filmicrgb.c` (GPL-3.0-or-later). When changing
  it, compare against upstream rather than reasoning from scratch, and check the 3D
  LUT accuracy with `cargo run --release --example filmic_lut_error -- photo.ARW`.
- `ops/primaries.rs`, `ops/equalizer.rs`, `ops/calibration.rs`, `ops/retouch.rs`,
  `ops/tone_curve.rs`, `ops/color_balance.rs` and `ops/diffuse.rs` follow Ansel's
  `colorprimaries.c`, `atrous.c`, `channelmixerrgb.c`, `retouch.c`/`pixel/heal.c`,
  `rgbcurve.c`, `colorbalancergb.c` + `splittoningrgb.c` and `diffuse.c` (same license;
  deviations are listed in the module docs). Diffuse's band pass is per channel plane, in
  short loops over 64-pixel chunks, one per operator (none at speed 0): keep it that way,
  it's most of the module's cost, and a saturating `f32 as i32` there stops it vectorising
  (hence `to_int_unchecked` in its `fast_exp`, which upstream's results don't depend on).
  Its built-in presets are Ansel's (`DIFFUSE_PRESETS`); darktable's use another edge
  energy, so their edge settings don't carry over. Colour balance's range weights are mirrored in TS (`toneRangeWeights`,
  for the settings graph), and its range mixers reuse calibration's mixer views
  (`MixerTarget`, `develop/modulePanel/mixer.ts`). Its per-pixel grading is split into short branch-free
  loops over 64-pixel chunks so they vectorise: keep it that way. The tone curve and the contrast equalizer draw with `curveAt` (`develop/curve.ts`), which mirrors `equalizer::curve`. Upstream sources:
  github.com/aurelienpierreeng/ansel, `src/iop/` and `src/pixel/colorequal_shared.c`.
- Film grain (`ops/grain.rs`, roadmap 4.19) follows Ansel's `crystgrain.c`, simulated once
  per setting on a flat field (a wrapping tile, cached per thread) and applied as the
  photo blurred by the measured response times that grain: the model is homogeneous, and
  the module docs list how that was checked. Keep the tile's simulation independent of the
  photo and the render (its cache is keyed by the parameters alone), and the grain at a
  frame pixel a function of its place (cells and offsets hashed from the frame, never the
  region), or previews, regions and exports stop agreeing.
- `rcd.rs` is Ansel's RCD demosaic (`src/iop/demosaic/rcd.c`, same license), for Bayer
  sensors at full resolution (`demosaic.rs`; downscaled bases are binned), and
  `markesteijn.rs` its Markesteijn 1-pass (`markesteijn.c`) for X-Trans. Both keep
  upstream's index arithmetic: compare with it line by line. An RCD pixel depends on the
  photosites within `rcd::BORDER`, so regions read their patch with that margin; tiles
  start on even photosites. Markesteijn's tiles are fixed on the sensor as upstream's: a
  region runs the tiles holding it, from `markesteijn::patch_bounds`.
- Images that aren't RAW files (JPEG, PNG, TIFF, WebP; `bitmap.rs`, roadmap 8.11) are a
  `RawPhoto` too, read as a plain RGB/grey layout and linearised by tables from their ICC
  profile. Their metadata has `imageFormat`. They start with an empty recipe and their
  original is empty (`originalRecipe`, not `originalEditParams`: pass the photo's to
  anything that compares or resets modules), and they have no filmic or lens correction
  (`RAW_ONLY_KINDS`; whatever applies a recipe fragment to a photo goes through
  `forPhoto`). Accepted extensions: the server's `IMAGE_EXTENSIONS` ↔ web `IMAGE_ACCEPT`.
  `bitmap::detect` tells a TIFF image from a TIFF-based RAW file; `tests/bitmap.rs`
  checks the golden RAWs aren't taken for images.
- Raw denoise (`rawDenoise`, roadmap 3.5): `nn.rs` runs ansel-denoise's networks (a port
  of Ansel's `nn_model.c`, checked against PyTorch by `tests/nn_parity.rs`; its 3×3
  kernel keeps upstream's accumulation order: keep it that way), `denoise.rs` the
  module (σ map from `data/noiseprofiles.bin`, built by `scripts/noise-profiles.mjs`
  with `data/noise-profile-aliases.json`: the database names cameras as rawspeed does,
  not as rawler does, so run the script again after updating rawler). Tiles are on a fixed grid
  (`denoise::TILE`), whatever the machine: don't make it depend on memory or cores, or
  photos denoise differently. The developer denoises beside renders
  (`pipeline/denoising.rs`: `next_denoise_tile` → `denoise::run_tile` anywhere →
  `provide_denoise_tile`), and swaps the denoised photo in once every tile is there;
  every public entry point that reads samples calls `sync_source` first. In the
  browser, tiles run on `denoisePool.ts`'s workers. A photo's denoise is kept (roadmap
  3.12, `denoise/kept.rs`, `RTDN2`: quantised at σ/2 per tile, rANS-coded by `rans.rs`)
  beside its RAW file, which it needs to be read, and gives any strength: named by
  `denoiseKeyName` ↔ `DenoiseKey::stem` (no strength), fingerprinted by the photo. Before
  denoising, the worker asks the page for it (`needKept`, `DenoiseSource.kept`) and holds
  tiles and model downloads until it answers; once denoised, it hands it over
  (`denoised`, `DenoiseSource.keep`: `keepDenoised`, and the backend's copy for a crash).
  The server keeps one per photo (`photos/keptDenoise.ts`, `/api/photos/:id/denoised`,
  uploaded by the browser, or made by the server's export worker), no larger than the RAW
  file, outside the quota, swept once unread for `KEPT_UNREAD_DAYS`; `fetchDenoised`
  reads the browser's cache, then the server (through a share giving originals too, read
  only). The server's workers read it when it's the recipe's (`RenderSource.kept`,
  `render/kept.ts`'s `takeKept`): previews, loupe tiles and exports, and a version is
  rendered again once one is stored (`versionsUsing`); what's copied or measured of the
  file itself (fast copy, focus map) reads `Developer::original_photo`. The
  module shows where it stands (`DenoiseStatus.kept`, by key, kept by
  `LocalRenderBackend`; `KeptDenoiseIcon`): `test:library` goes through its states. With WebGPU, one of them runs the tiles'
  nets on the GPU first (`packages/pipeline/src/gpuDenoise.ts`, roadmap 2.8; the rest of a tile is
  `denoise::TileRun`, stepped): its shader mirrors `nn.rs`'s convolution order and
  GELU (`fast_erf`'s coefficients come from Rust), so a change there changes it too
  (`test:gpu-denoise` in `apps/web`: identical on SwiftShader). As diffuse's, its
  results are used as they are, kept and exported. Models are pinned by hash in
  `scripts/fetch-denoise-models.sh` (sizes in `DENOISE_MODEL_BYTES`): never change the
  file behind an id; a retrained model is a new version (`LATEST_DENOISE_VERSION`).
- Lensfun (roadmap 3.6): the lens instance's `lensfun` is one shot's profile (mirrored:
  `params::LensfunProfile` ↔ `LensfunProfile`), evaluated by `LensProfile::from_lensfun`
  into the embedded data's tables; with it, the file's embedded data isn't used. The
  database (`packages/pipeline/lensfun/lensfun.json`, from `scripts/lensfun-db.mjs`,
  CC BY-SA 3.0) is read in TS only (`lensfun.ts`, a port of lensfun's search and
  interpolation): pass it to `defaultRecipe` (server: `lensfun()` from `node.ts`; app:
  `develop/lensfun.ts`, loaded only when `mayUseLensfun`). Presets, styles and
  copy/paste carry the strengths, never a profile (`presetParams`, `styleInstance`).
- Focus areas (roadmap 8.9): `focus.rs` measures each edge's blur per photo in the sensor
  frame (`focus/edges.rs`; `FocusMap` ↔ `focus.ts`, mirrored, cells deflated);
  `FOCUS_VERSION` in both: bump it when the measure changes, and stored maps are
  measured again, by the render worker or the zoom worker (`isCurrentFocus`). Maps are
  hundreds of KB, so they're files in the object store (`photos/focus.ts`: `storeFocus`,
  `readFocus`, `focus/<storage key>.json`), `photos.focus_version` saying which measure;
  keep them out of the database (in one, they made it 18 GB). The developer shows the stored one (`photoFocus`: measured
  then if it never was), whatever file it has open, and measures locally only outside the library. It's a property of the capture, never of a recipe: views place it
  with the recipe's `SensorMapping` (`focusView`, `useFocusView`). The overlay's opacity
  curve is in `focusOverlay.ts` and `examples/focus.rs`, which draws it over photos:
  look at them after changing the measure.
- Photo maps (roadmap 4.23: depth, sky): a mask's `depth` and `sky` parts (both
  languages) select a range of one of the photo's maps, properties of the capture in the
  sensor frame (`maps.rs`: `MapKind`, `PhotoMap`, `RTDEPTH1`/`RTSKYMP1`; `depth.rs`,
  `sky.rs` turn each net's answer into one). Each is estimated by its net (`MAP_MODELS`,
  `MAP_NETS`: Distill-Any-Depth Small, `skyseg`'s U²-Net) from what
  `Developer::map_input` renders, once, when a recipe or a view first needs it, and stored
  (`photos/maps.ts`: `withMaps`, `depth/<storage key>.rtdepth`, `sky/….rtsky`;
  `photos.depth_version`, `sky_version`). The developer makes it first, in the browser
  (roadmap 4.23's runner, `develop/nets/`: onnxruntime-web on WebGPU in `net.worker.ts`,
  the model from `/api/net-models/:id`, cached; through `RenderBackend.estimateMap`):
  asking with `estimate=browser` claims the photo's map of that kind, so the server's own
  estimate (`apps/server/src/maps/`, models in `models/depth` and `models/sky`,
  `scripts/fetch-depth-models.sh`, `fetch-sky-models.sh`; for agents, shares, renders and
  browsers without WebGPU) waits for its upload (`PUT /api/versions/:id/<kind>`, checked
  by `isPhotoMap` as `PhotoMap::from_bytes` reads) for `CLAIM_MS`. The first map stored
  is the photo's, and an upload answers it. A net the browser runs gives the server's map
  to a level or so (`npm run test:nets -w @rawtisserie/web`). Maps are spatial, in the
  drawn part's raster keyed by their fingerprints (`Drawn::with_maps`): a renderer
  without a map renders its parts as selecting everything. Every renderer that may render
  a recipe using one (`usesMap`, `mapsUsed`) gets it: the developer, library previews and
  exports (`setMapSource`), the server's workers (`RenderSource.maps`). A new kind goes
  into `MapKind` and `MAP_KINDS` with all of the above (a version column, a route per
  kind, a model in `check-image.ts`). A new model or a change to the measure is a new
  `MAP_MODELS`/`MAP_VERSIONS` entry, with maps made again; never on multiple exposure (its
  mask is on the other photo's frame).
- Fast mode (roadmap 10.4): a RAW file's fast copy (`fast.rs`, `RTFAST1`, a few MB: the
  mosaic binned by `fast::block`, 10 bits, predicted and deflated, with a `PhotoHeader` of
  what decoding read) opens at the original's size (`Source::Fast`: each photosite reads
  its cell), so recipes, shapes and the sensor mapping are the same on both. Anything that
  reads samples must work on it, or refuse it (`denoise::supported`). The server makes it
  in the zoom worker on first ask and keeps it at `fast/<storage key>.<FAST_FORMAT>`
  (`photos/fast.ts`), deleted with the photo. Bump `FAST_FORMAT` when the format changes,
  and remove the old format's files with it: `deleteFast` only knows the current key. In the app, `LibraryDeveloper` chooses what to
  open (`chooseOpening`, `develop/fastMode.ts`) and swaps the original in
  (`HighResDownload`); `DeveloperView`'s `fast` renders again on the swap, and what needs
  the original (exports, raw denoise's `needsHighRes`) asks for it. Focus areas don't: a
  library version's come from the server (`/api/versions/:id/focus`, `focusSource`). A
  multiple exposure blends in the other photo's copy meanwhile (`fastByHash`,
  `/api/originals/:sha256/fast`), its original after the swap; `Layer::key` tells them
  apart (`fast_block`). The app
  says "Fast mode" and "High-res", never "proxy". In a browser: `test:library`'s Fast mode cases.
- A RAW file's +0.7 EV push is the recipe's hidden `exposurePush` (roadmap 3.11), a gain
  at the start of the point chain, before every exposure instance: exposure's `ev` is
  relative to the camera's. Anything that makes a recipe from another keeps it (spread
  the recipe, or pass it on: `normalize`'s `push`), images have none (`forPhoto`), and
  the partial recipes that measure a module's input carry it for kinds from exposure on
  (and `PointMasksKey` has it). v8 exposures are migrated by `migratePush` ↔
  `migrate_push`; styles and presets by their own rules (`withoutPush`).
- White balance is colour calibration's job: the base image is balanced for D65 light
  (camera reference multipliers), and every recipe has a `colorCalibration` instance
  adapting from the as-shot light. A recipe without it renders D65-balanced colours.
- Creative LUTs (`ops/clut.rs`, the `lut` kind) are identified by the SHA-256 of their
  canonical form (`Clut::to_canonical`), not of the file. Recipes refer to them by that
  id; renderers get the tables separately (`ClutStore`: `Developer::luts_mut`,
  `PointRenderer::luts_mut`, wasm `loadLut`), so every pool worker needs them too, and a
  LUT that isn't loaded is skipped. They run after filmic on encoded sRGB (`Looks` in
  `ops/point.rs`); interactive renders bake them into filmic's 3D table
  (`FilmicStage::with_looks`), whose cache is keyed by filmic's parameters and the LUTs.
  They're stored and sent packed (`Clut::to_packed`, `.clut` files). The server keeps one
  file per table (`luts`) and a row per user who has it (`user_luts`, hidden rather than
  deleted, so recipes keep rendering); `collectLuts` removes tables nobody has, at start.
  Built-in LUTs are files in `packages/pipeline/luts/` listed in `BUILTIN_LUTS`: never
  change or remove one (recipes refer to its id), retire it instead.
- Multiple exposure (`ops/multiple_exposure.rs`, the `multipleExposure` kind) blends another
  photo into the base, as it comes off the sensor (scaled to cover, centred). It refers to it
  by its original's SHA-256 (`PhotoRef`, `photos.sha256`), so it survives transfers and
  re-imports. Renderers get the photos separately, like LUTs (`ExposureStore`:
  `Developer::exposures_mut`, wasm `loadExposure`; `exposurePhotos` lists them); one that
  isn't loaded is skipped. The blend is part of the base's key (`Layer::key`, in
  `GeometryKey::layer` and the patch). Every renderer must load them: the developer
  (`RenderBackend.setExposureSource`, `/api/originals/:sha256`), the library export and
  previews, and the server's render and zoom workers (`RenderSource.exposures`).
  The photo is chosen with `PhotoPicker` (roadmap 4.16), the library's grid and filters
  over its own state (`useStateSearch`): anything new that chooses a photo uses it.
- Edit params are versioned (`CURRENT_VERSION` / `EDIT_PARAMS_VERSION`, currently 9).
  Breaking look changes add a migration that sets `render_status = 'pending'` so
  library previews are re-rendered, with `render_background = true`: the render queue
  takes those only when nothing else waits, most recent captures first (`Lanes`).
  Saved presets and styles (`presets.payload`) hold recipe fragments too: a migration
  that renames or reinterprets parameters must also handle them (`normalizeModulePreset`,
  `normalizeStyle` in `packages/pipeline/src/presets.ts`). A kind with distinct parts
  (e.g. colour calibration's tabs) lists them in `PRESET_GROUPS`, which must cover all
  its parameters.
- A recipe (v3) is a list of module instances; pipeline order is fixed by `ModuleKind`
  (same order as `MODULE_KINDS` in TS), and a kind without an enabled instance is
  skipped. A new module kind goes into the `modules!` macro in `params.rs`, the TS
  `ModuleParams`/`MODULE_KINDS`/`defaultModuleParams`, and the matching pipeline stage.
  Older recipes are migrated on load (`params/v2.rs` ↔ `migrateV2`); the TS tests
  check that both normalise sample recipes identically.
