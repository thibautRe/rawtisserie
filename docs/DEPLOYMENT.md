# Deployment

How RAWtisserie runs in production and how changes get there. Keep this file in step
with the code: a change to what runs, where it stores things or how it's built and
checked updates the diagram and the sections below.

## Today

One Node process serves the API and the built web app, behind a reverse proxy that
terminates HTTPS. It ships as a [container image](#container-image), run on a VPS with
[`deploy/`](#on-a-vps-deploy).
`npm run build && npm run start -w @rawtisserie/server` on a machine works too.

```
                         browser
   ┌────────────────────────────────────────────────────┐
   │ web app (library + developer)                      │
   │ pipeline worker (wasm) + point pool (≤ 4 workers)  │  every interactive render
   │                                                    │  and every export
   │ net worker (onnxruntime-web, WebGPU)               │  depth and sky maps
   │                                                    │  (4.23), sent to the server
   └──────────────────────────┬─────────────────────────┘
                              │ HTTPS
   ┌──────────────────────────▼─────────────────────────┐
   │ reverse proxy (TLS)                                │
   └──────────────────────────┬─────────────────────────┘
                              │ HTTP :4000 (PORT)
   ┌──────────────────────────▼─────────────────────────┐
   │ Node ≥ 24, TypeScript run directly (no build step) │
   │  Fastify: /api/…, /mcp and apps/web/dist           │
   │  on start: migrations (MIGRATE_ON_START),          │
   │            collectLuts                             │
   │  render queue ─▶ RENDER_CONCURRENCY worker threads │  thumbnails, previews,
   │                  (wasm, AVIF by sharp), stopped    │  auto-tune write-back
   │                  after 2 min idle                  │
   │  zoom worker ─▶ 1 thread, last RAW kept decoded    │  loupe tiles at 100 %,
   │                                                    │  fast copies (10.4),
   │  ONNX models (onnxruntime, this process)           │  depth, sky maps no browser
   │                                                    │  made first (4.23),
   │                                                    │  search embeddings
   │  export worker ─▶ 1 thread, one photo at a time    │  exports on the server
   │                   (admins), stopped after 2 min    │  (kept 24 h, swept hourly)
   └─────────────┬──────────────────────┬───────────────┘
                 │ DATABASE_URL         │ S3_BUCKET, or STORAGE_DIR
   ┌─────────────▼─────────┐  ┌─────────▼───────────────────────────┐
   │ Postgres 18, pgvector │  │ object store (apps/server/storage)  │
   │ users, photos,        │  │ originals/<storage_key>             │
   │ versions, history,    │  │ renders/<xx>/<version>-<size>.avif  │
   │                       │  │   (.jpg: made before AVIF)          │
   │ presets, LUT rows,    │  │ luts/<xx>/<id>.clut                 │
   │                       │  │ fast/<storage_key>.<format>         │
   │                       │  │ depth/<storage_key>.rtdepth         │
   │                       │  │ sky/<storage_key>.rtsky             │
   │                       │  │ denoised/<photo>                    │
   │ export jobs           │  │ exports/<export>/<position>         │
   └───────────────────────┘  └─────────────────────────────────────┘
```

Configuration is environment variables (`.env.example`): `DATABASE_URL`, `STORAGE_DIR`,
`PORT`, `ALLOW_SIGNUP` (false: sign-up needs an invitation), `LANDING_PAGE` (true: signed-out
visitors get the landing page at `/`, else the sign-in page), `DEFAULT_STORAGE_QUOTA_GB`
(for accounts created without one), `COOKIE_SECURE` (true behind HTTPS), `TRUST_PROXY`
(true behind a reverse proxy that sets X-Forwarded-For, as `deploy/` does: rate limits count
signed-out requests by the client's address), `RENDER_CONCURRENCY`, `MIGRATE_ON_START`, `ALLOW_PRIVATE_INSTANCES` (see below), and the
`S3_*` settings.

**Instances talk to each other** when a user sends photos from one to another (Settings,
Other instances; roadmap 8.10): the sending server makes HTTPS requests to the address
the user gave, with a token made on the receiving one, which only lets it add to that
user's library (`/api/transfer/…`). Since the server makes these requests, it refuses
private and loopback addresses unless `ALLOW_PRIVATE_INSTANCES=true` (for testing
between local instances): a user could otherwise reach what only the server can (the
database, a cloud's metadata service). Sending from a laptop to a public instance needs
nothing on either side. Transfers run in the server, resume when it restarts, and are
recorded in `transfers` (the tokens of other instances are stored as given, in
`remote_instances`). Since roadmap 8.24 an instance may also **pull** from another (a
`pull` token made there: `/api/transfer/pull/…` serves its feed of changed versions,
their originals and its settings), so a laptop keeps up with a server that can't reach
it; and a connection **kept in step** (a link) pulls and sends on a timer, every
`LINK_MINUTES` (5), from the server that made the connection. Versions carry a change
number for that feed (`versions.change_seq`, kept by triggers on `versions`, `photos`
and `collections`).

**Agents** reach a user's library through `/mcp` (roadmap 8.17): a Model Context
Protocol server in the same process, stateless (Streamable HTTP, a server per request),
for an access token with agent scopes (`access_tokens.scopes`). Its tools call the app's
own routes in-process (`app.inject`, as the token's user), so they share their checks and
limits; `/mcp` is rate limited per token on top. Clients sign in with OAuth 2.1
(`oauth/`): the server is its own authorization server, discovered at
`/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server`,
with `/oauth/register`, `/oauth/token` and `/oauth/revoke`; the consent page is the
app's `/oauth/authorize`. Its URLs come from the request (`X-Forwarded-Proto/-Host` with
`TRUST_PROXY`), so the proxy must set them; connections are `access_tokens` rows with a
`client_id`, `oauth_clients` and `oauth_codes` hold the rest, swept hourly. claude.ai
reaches it from Anthropic's addresses (160.79.104.0/21): a firewall must let them through.
Nothing else to configure: the reverse proxy must pass `/mcp`, `/oauth/` and
`/.well-known/` through (`deploy/`'s sends everything) and not buffer `text/event-stream`.

## Accounts

Sign-up is by invitation: admins create them at `/admin/invitations` (a link that
creates up to N accounts, each with a storage quota, optionally expiring), and set each
user's quota at `/admin/users`. `/admin` itself is an overview of the instance
(accounts, photos, storage, and the render queue: what's waiting now, and its peak, longest
wait and throughput over 24 hours and 7 days, from the hourly `render_stats` table). Quotas count original files only, those in the trash included. A new server
has no admin, so the first one comes from the command line:

```sh
docker compose exec app node apps/server/src/scripts/invite.ts      # prints /signup?invite=…
# sign up at https://<domain>/signup?invite=…, then:
docker compose exec app node apps/server/src/scripts/user-admin.ts you@example.com
```

Outside Docker: `npm run user:invite -w @rawtisserie/server` and
`npm run user:admin -w @rawtisserie/server -- you@example.com` (`--revoke` takes admin
rights away). `invite.ts` takes `--uses`, `--quota-gb` and `--label`; without
`--quota-gb` the accounts are unlimited.

## Storage

Originals, renders and uploaded LUTs are objects by key (`apps/server/src/storage/`):
files under `STORAGE_DIR` by default, or an S3-compatible bucket when `S3_BUCKET` is set
(`S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and
`S3_PATH_STYLE=true` for servers that need it). `STORAGE_DIR` then only holds uploads in
progress (written there while being hashed, so a duplicate never reaches the bucket)
and the web app's built files (`web-assets/`, see [Caching](#on-a-vps-deploy)). The
app's imports send files in 8 MiB chunks (`/api/uploads`, rows in `uploads`), appended
to `tmp/uploads/<id>` until complete, so an interrupted upload resumes; the server
deletes those untouched for a day, at start and every hour. Keep `tmp/` on the volume:
uploads resume across a restart. Agents import through the same rows (roadmap 8.21): `start_import`
answers each file an address, `/api/upload-links/<token>` (only the token's hash is kept,
in `uploads.link_hash`; it expires after 12 hours), which takes the whole file in one PUT
without a cookie or token, so the proxy must pass `/api/upload-links/` with large bodies
too.

- **Served through the server**, not by redirecting to presigned URLs: everything stays
  on one origin, which cross-origin isolation (roadmap P.5) needs, and browsers cache
  originals, renders and tiles anyway. Traffic between the server and OVH's object
  storage in the same region is free.
- **Workers read through it too:** the render, zoom and export workers fetch the
  original and the uploaded LUTs from the store, and write renders (and exported files,
  deleted a day later) to it.
- **Moving a library** from disk to a bucket: the keys are the paths under
  `STORAGE_DIR`, so copy them across with the server stopped, then start it with the
  `S3_*` settings:

  ```sh
  rclone copy data/ remote:bucket --exclude 'tmp/**'
  ```

- **Tests:** `src/storage/storage.test.ts` runs both stores; the S3 one against a real
  server when `TEST_S3_ENDPOINT` is set (CI uses `rclone serve s3`).

## Container image

`Dockerfile` at the root, in seven stages:

1. **wasm** (`rust:1-slim`): `scripts/build-wasm.sh`, with the prebuilt `wasm-bindgen`
   matching the crate's version (`WASM_BINDGEN_VERSION`, keep it in step with
   `Cargo.toml`).
2. **denoise-models** (`debian:stable-slim`): `scripts/fetch-denoise-models.sh`, the raw
   denoise networks (ansel-denoise's, ~100 MB, pinned by SHA-256) into `models/denoise`.
3. **embedding-models** (`debian:stable-slim`): `scripts/fetch-embedding-models.sh`,
   SigLIP 2 as ONNX (search by description, roadmap 8.16; ~0.9 GB, pinned by revision
   and SHA-256) into `models/embeddings` (`EMBEDDING_MODELS_DIR`).
4. **depth-models** (`debian:stable-slim`): `scripts/fetch-depth-models.sh`,
   Distill-Any-Depth Small as ONNX (masks' depth ranges, roadmap 4.23; ~100 MB, pinned
   by SHA-256, an asset of this repository's `depth-models-v1` release, made by
   `scripts/export-depth-model.py`) into `models/depth` (`DEPTH_MODELS_DIR`).
5. **sky-models** (`debian:stable-slim`): `scripts/fetch-sky-models.sh`, the `skyseg`
   U²-Net as ONNX (masks' sky parts, roadmap 4.23; ~180 MB, MIT, from Hugging Face,
   pinned by revision and SHA-256) into `models/sky` (`SKY_MODELS_DIR`).
6. **web** (`node:26-slim`): `npm ci`, then the Vite build (onnxruntime-web's wasm among
   its assets, ~27 MB, fetched only when the developer runs a net).
7. **runtime** (`node:26-slim`): the server's production dependencies only
   (`npm ci --omit=dev -w @rawtisserie/server`; onnxruntime-node's libraries for other
   platforms than Linux removed), the whole of `packages/pipeline`
   (sources, built-in LUTs, lensfun's database; its wasm from stage 1) and of
   `packages/api` (the API's types, and values like `COLOR_LABELS`), the server's
   sources and migrations, `apps/web/dist` and `models/denoise` (served at
   `/api/denoise-models/:id`, `DENOISE_MODELS_DIR`; browsers download a model the first
   time a recipe uses it), `models/embeddings`, `models/depth` and `models/sky` (the last
   two also served at `/api/net-models/:id`, which the browser's net worker downloads
   once, for the developer to estimate the maps itself). Its last step runs `apps/server/src/scripts/check-image.ts`:
   what the server reads at run time, used as it uses it (an image decoded, its default
   recipe with lensfun's database, rendered and encoded by sharp; the LUTs, the models
   (both encoders of the embedding model run; the depth and sky models each make a map,
   as `photos/maps.ts` does),
   the web app, the migrations, the API package). An image missing a file fails to build, in CI before
   it's published, rather than in production (lensfun's database did, 2026-11-19).
   Runs as `node`.

Anything the server imports at run time must be in its `dependencies`, not
`devDependencies`, or the image fails to start. The native dependencies are
`onnxruntime-node` (its prebuilt libraries are in the package) and `sharp`
(libvips with libaom, encoding the renders as AVIF): npm installs its prebuilt binaries
for the platform it runs on (`@img/sharp-linux-x64` or `-arm64`, glibc), from the
optional dependencies the lockfile lists, so the runtime stage must not omit optional
dependencies.

```sh
podman build -t rawtisserie .
podman run -p 4000:4000 -v rawtisserie-data:/data \
  -e DATABASE_URL=postgres://… -e COOKIE_SECURE=true rawtisserie
```

The image sets `HOST=0.0.0.0`, `PORT=4000` and `STORAGE_DIR=/data` (a volume: originals,
renders, LUT tables). The rest of the configuration comes from the environment as
above. Migrations run on start, and SIGTERM closes the server and the database pool. About 460 MB
with the denoise models.

`--build-arg REVISION=<commit>` (CI passes its SHA) becomes `RAWTISSERIE_REVISION`, the
build's identity. Renders that failed are retried without anyone's help: after 1 minute,
10 minutes and 1 hour (what passes: storage, a worker out of memory), then again by each
new build when it starts (what a deploy fixes). Without the argument, every start counts
as a new build.

## On a VPS: `deploy/`

Decided 2026-11-12: one VPS at OVH runs everything below with Docker Compose
(`deploy/compose.yaml`), with originals, renders and LUTs in OVH Object Storage (set
`S3_BUCKET` in `deploy/.env`; without it they stay in the `app-data` volume). Postgres
moves to a managed instance later, when failover is worth the cost.

```
   browser ──HTTPS──▶ VPS ┌───────────────────────────────────────────────────┐
                          │ caddy        :80 → :443, certificates, zstd/gzip  │
                          │   └▶ app     the server image (:4000, internal)   │
                          │        │     volume app-data: uploads in progress,│
                          │        │     web app files of the last builds     │
                          │        ▼                                          │
                          │ db           Postgres 18, pgvector, volume db-data │
                          │   ▲                                               │
                          │ backup       nightly pg_dump, moved to the bucket │
                          │              (30 days kept there) ────────────────┼──┐
                          │ monitor      disk, memory, load, app, backups ────┼──┼─▶ ntfy
                          └───────────────────────┬───────────────────────────┘  │   (phone)
                                                  │ S3, same region              │
                          ┌───────────────────────▼───────────────────────────┐  │
                          │ OVH Object Storage: originals, renders, LUTs      │  │
                          │ (a separate bucket) database dumps ◀──────────────┼──┘
                          └──────────────┬────────────────────────────────────┘
                                         │ OVH replication (no key on the VPS)
                          ┌──────────────▼────────────────────────────────────┐
                          │ Paris (EU-WEST-PAR): originals and LUTs in Cold   │
                          │ Archive, database dumps in Standard               │
                          └───────────────────────────────────────────────────┘
```

In production (GRA), OVH copies originals and LUTs to `rawtisserie-originals-archive` and
the dumps to `rawtisserie-backups-par`, in Paris, as they're written; no credential on the
VPS reaches those buckets. Set up 2026-12-09; how and why:
[DISASTER-RECOVERY.md](DISASTER-RECOVERY.md).

Everything is in the repo except `deploy/.env` (from `deploy/.env.example`): the
domain, the Postgres password, the image tag, sign-up, render concurrency, the
storage bucket, the backup settings and the alerts' topic. Only Caddy's ports are published; the app and Postgres are reachable
from the compose network only.

**Setting up** (Docker with the compose plugin, the domain's DNS pointing at the
machine, ports 80 and 443 open):

```sh
git clone https://github.com/thibautRe/rawtisserie.git && cd rawtisserie/deploy
cp .env.example .env    # fill it in
docker compose up -d
```

**Memory:** at most `RENDER_CONCURRENCY` + 2 RAWs are decoded at once (the render
queue, the zoom worker and the export worker), and all stop their workers when idle, since WebAssembly
memory never shrinks. In case of a spike, the host has a 4 GB swap file rather than
a memory limit on `app`, which would kill the whole server instead of slowing it down:

```sh
sudo fallocate -l 4G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/90-rawtisserie-swap.conf && sudo sysctl --system
```

**Logs** go to the host's journal (`logging: journald` in the compose file), kept 14
days, as the privacy policy says: they hold requests' IP addresses. Set it once:

```sh
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nMaxRetentionSec=14day\n' | sudo tee /etc/systemd/journald.conf.d/90-rawtisserie.conf
sudo systemctl restart systemd-journald
```

`docker compose logs app` reads them as before, `journalctl -t rawtisserie-<container>` too.

Then make yourself an admin (see [Accounts](#accounts)).

**Updating:** automatic: every commit on `main` that passes CI is deployed (see
"Deploying from CI" in [On a VPS](#on-a-vps-deploy)). By hand, `./deploy.sh <full commit sha>` in
the deploy directory does the same; it pins that build in `.env` (`RAWTISSERIE_IMAGE`),
so rolling back is deploying an older commit's SHA. Migrations run when the app starts,
and aren't undone by a rollback. `deploy/` itself (compose file, Caddyfile, backup and
monitor services, `deploy.sh`) is deployed with it: the image carries the commit's
`deploy/` (`/app/deploy`), and `deploy.sh` installs those files before starting it,
refusing if the new compose file doesn't work with the machine's `.env`. Then
`docker compose up -d` recreates whatever service's configuration changed, backup and
monitor are rebuilt if theirs did, and Caddy reloads a new Caddyfile. A rollback puts
back that commit's files too. `.env` is the machine's own: only `RAWTISSERIE_IMAGE` is
written there. Images from before 2026-12-07 have no `deploy/`: deploying one leaves the
files as they are. Once the app answers, `deploy.sh` removes the app's other images but
the one it replaced (each is ~3 GB; an older one is pulled again to roll back to it). The
image's models (~1.2 GB) are its first layers after Node's, with fixed file times, so
images share them and a deploy doesn't download or store them again.

**Deploying from CI:** the workflow's last job, **Deploy**, after the image is
published, connects to the VPS over SSH and runs `deploy.sh` with the commit's SHA:
it pulls `sha-<commit>`, installs its deploy files, records it in `.env`, restarts the app and waits for
`/api/health`, failing with the app's logs if it doesn't answer. Its key is in the
repository's secrets (`DEPLOY_SSH_KEY`, with the server's host key in
`DEPLOY_KNOWN_HOSTS` and the address in the `DEPLOY_HOST` variable), and on the server
it's restricted to that script:

```
restrict,command="/home/ubuntu/rawtisserie/deploy.sh" ssh-ed25519 AAAA… rawtisserie-ci-deploy
```

in `~/.ssh/authorized_keys`, so whatever is sent, it can only deploy a published
build: no shell, no forwarding. To revoke it, delete that line. To replace it,
generate a key, put that line with the new public key there and the private key in
`DEPLOY_SSH_KEY` (`gh secret set DEPLOY_SSH_KEY < key`). Runs show under the
repository's `production` environment.

**Caching:** the web app's built files (`/assets/…`) are named by a hash of their
content and sent with a one-year `immutable` cache, so browsers never ask for them
again; `index.html` is `no-cache`, so a deploy shows on the next load. A tab opened
before a deploy still loads its own files afterwards (routes and workers are loaded
when first needed), so they're served from `STORAGE_DIR/web-assets/`
(`apps/server/src/webAssets.ts`): each start adds the build's files there, and removes
those not part of a build for 30 days. A file not there is a 404, not `index.html`, so
a tab older than that fails clearly rather than running HTML as a script. Revalidating the wasm on every load (it
used to be `max-age=0`, fetched by every worker) left Firefox with corrupted cache
entries (`NS_ERROR_FILE_CORRUPTED`) behind Caddy's zstd compression.

**Proxy:** `deploy/Caddyfile`. Production is `rawtisserie.com` (since 2026-11-30);
`REDIRECT_DOMAINS` sends `www.rawtisserie.com` and the former
`rawtisserie.thibaut.re` there. Session cookies are per host, so a change of `DOMAIN`
signs everyone out, and instances that connected to this one must be added again with
the new address (transfers don't follow redirects). Caddy sets `X-Forwarded-*`, which the server reads, and
has no request body limit: the server enforces its own (400 MB per file, 16 MiB per
chunk). A proxy with a default limit (nginx: 1 MB) would break uploads.

**Backups** (`deploy/backup/`, the `backup` service: Postgres's image with rclone): once
a day from `BACKUP_HOUR` (UTC), `pg_dump --format=custom` to
`BACKUP_DIR/rawtisserie-YYYY-MM-DD.dump`. A day missed while the machine was down is
caught up when it starts. With `BACKUP_S3_BUCKET` set, each dump is moved to that
bucket: deleted from the machine once uploaded, so the disk only needs room for the
dump being made. Dumps older than `BACKUP_KEEP_DAYS` (30) are deleted from the bucket
(only `rawtisserie-*.dump`: anything else in it is left alone). A failed upload is
retried every 10 minutes, the dump staying on the machine meanwhile, and the service
uploads on start, so a configuration mistake shows in `docker compose logs backup` at
once. Without a bucket, dumps stay in `BACKUP_DIR` for `BACKUP_KEEP_DAYS`.
`BACKUP_DIR/.last-success` is when the last dump was safe; the monitor alerts when
it's older than `BACKUP_MAX_AGE_HOURS` (26). Use a bucket of its own and an S3 user limited to it. Those credentials sit on
the VPS and can delete dumps: turn on versioning on the bucket (production's is, and
its S3 user can't delete versions), or object lock. The dumps are not encrypted by us. They cover the database only. Copies in another region, of the dumps and of the
originals, and what to do when something is lost: [DISASTER-RECOVERY.md](DISASTER-RECOVERY.md)

**The archive check** (in the same service, with `ARCHIVE_S3_BUCKET` set): once a day,
after the dump is safe, it lists the archive's `originals/` with an S3 user that can
only read the archive, and compares them with the database's photos older than an
hour; with `ARCHIVE_DUMPS_BUCKET`, it also counts the dumps of the last two days there.
`BACKUP_DIR/.archive-check` holds the result (the first missing keys are in the
service's logs). The monitor alerts when originals are missing, when no recent dump
is in the copy, and when the check hasn't succeeded for `ARCHIVE_MAX_AGE_HOURS` (50)
(roadmap 7.12). The same image has `restore.sh`, run by hand for restores and the
quarterly drill; its `target` remote (`RESTORE_S3_*`) is set only during a restore.

**Alerts** (`deploy/monitor/`, the `monitor` service: a shell script in Alpine with
curl): every 5 minutes it checks the disk holding `BACKUP_DIR` (above
`DISK_ALERT_PERCENT`, 80), memory (90 %) and swap (50 %), the 15-minute load average
(2 per CPU), `/api/health` (two failures in a row), the last backup and whether a
newer kernel waits for a reboot (`/boot`'s `vmlinuz` link). Each goes to the ntfy topic
`NTFY_URL` when it starts, every 6 hours while it lasts and when it's over; it also
says when it starts and sends a summary on Mondays, so silence means it's running.
Subscribe to the topic in the ntfy app; on ntfy.sh, a topic's name is its only
secret. It sees memory and load from `/proc` (the whole machine's), and mounts only
`BACKUP_DIR` and `/boot`, not the host's `/` (Docker mounts recursively, and `/run`
holds docker.sock). It can't tell you the machine itself is down: an external uptime
check would.

**Deleted photos** go to the user's trash (`/settings/trash`) for 30 days first. The app deletes
what's older every hour (and when it starts), and that, or a user deleting from the
trash, is the only way originals and renders leave storage. Of a file deleted for good,
only its SHA-256 is kept (`deleted_originals`), so that importing it again asks first.
Restoring a database dump
older than a purge brings back rows whose files are gone: their renders are missing and
they can't be rendered again.

To restore one, fetch it from the bucket first (with the backup service's rclone
configuration). `deploy/backup/restore.sh` does the same from the copy in Paris
(`dump fetch`, `database`), and restores originals from the archive:
[DISASTER-RECOVERY.md](DISASTER-RECOVERY.md#the-restore-script).

```sh
docker compose run --rm --entrypoint rclone backup \
  copy offsite:$BACKUP_S3_BUCKET/rawtisserie-YYYY-MM-DD.dump /backups
docker compose stop app
docker compose exec -T db pg_restore -U rawtisserie -d rawtisserie --clean --if-exists \
  < backups/rawtisserie-YYYY-MM-DD.dump
docker compose start app
```

**The image** comes from GHCR: CI publishes `ghcr.io/thibautre/rawtisserie` (the
default `RAWTISSERIE_IMAGE`) from every commit on `main` that passes, as `latest` and
`sha-<commit>`. The package is private like the repository, so the VPS logs in once
with a token that can only read packages (a classic personal access token with
`read:packages`):

```sh
echo "$TOKEN" | docker login ghcr.io -u thibautRe --password-stdin
```

For the same reason, `git clone` on the VPS needs a read-only deploy key; copying
`deploy/` there works too, as nothing else in the repository is used.

## CI

GitHub Actions (`.github/workflows/ci.yml`), on every push to `main` and every pull
request. Five jobs run in parallel:

- **Rust:** `cargo nextest run --workspace --cargo-profile ci` (every test binary at once,
  in the `ci` profile: release without LTO), golden-image tests included. The golden RAWs are
  cached by `raws.txt`'s hash; when the golden test fails, its renders and ΔE heatmaps
  (`target/tmp/golden/`) are uploaded as an artifact. The raw denoise executor is
  checked against ansel-denoise's PyTorch fixtures (`scripts/fetch-nn-fixtures.sh`,
  cached by that script's hash).
- **TypeScript:** builds the wasm (`wasm-bindgen` pinned to the crate's version), then
  `format:check`, `typecheck`, `lint` (oxlint, `.oxlintrc.json`), the workspaces' tests and the production web build. The
  tests get an S3 server (`rclone serve s3`, `TEST_S3_*`) and a Postgres service (the
  deployed version, with pgvector: pgvector's Debian image, `TEST_DATABASE_URL`) for those that need one, which skip without them.
- **Browser checks:** builds the wasm and fetches the golden RAWs as above and the
  quarter raw denoise models (`fetch-denoise-models.sh models/denoise quarter`, cached
  by that script's hash, for the GPU denoise check on SwiftShader) and, in the GPU part,
  the depth and sky models (`fetch-depth-models.sh`, `fetch-sky-models.sh`, cached the same
  way, for the nets check), installs
  Playwright's Chromium (cached by the lockfile's hash), and runs every
  `apps/web/perf/*.check.ts`, one file at a time (each builds the app and serves it on its
  port), the API mocked. They're split over four runners by time (the job's matrix: GPU
  parity, the library, diffuse and crashes, and the rest, which runs every file the others
  don't name): move a file between parts when one grows past the others.
- **Container image:** builds the `Dockerfile`, with Buildx's GitHub Actions cache; its
  last step checks the image (`check-image.ts`, above).
- **Deploy configuration:** `docker compose config` on `deploy/compose.yaml`,
  `caddy validate` on the Caddyfile, `shellcheck` on the backup, monitor and deploy
  scripts and a build of their images.

`gpu-windows.yml` runs apart, when the GPU shaders change: the GPU diagnosis page
(`docs/PERFORMANCE.md`) in Windows browsers. It publishes nothing, and deploys don't wait for it.

Then, on pushes to `main` only and once all five passed, **Publish the image** builds it
again from the cache and pushes it to GHCR (`latest` and `sha-<commit>`, see
[On a VPS](#on-a-vps-deploy)), with the workflow's `GITHUB_TOKEN`, and **Deploy** puts
it on the VPS ("Deploying from CI" in [On a VPS](#on-a-vps-deploy)).

Pull requests, from forks too, run the five checks and nothing else: the workflow's
token is read-only (`permissions: contents: read`, `publish` alone asks for more), no
secret is used outside `deploy`, and the golden RAWs and fixtures come from public
addresses. A first-time contributor's runs wait for approval in the pull request (the
repository's Actions setting).

Not in CI: `test:perf`, the slider drags' main-thread budgets, which depend on the
machine (see the roadmap's Cross-cutting).

The workflow's actions are pinned to commits (the version in a comment), and Dependabot
(`.github/dependabot.yml`) proposes the new commits weekly, grouped in one pull request.

SonarCloud analyses `main` on its own (automatic analysis, outside this workflow); its
settings are in `.sonarcloud.properties` (the logo exploration page out of duplication).
