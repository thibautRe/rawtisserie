# Backups and disaster recovery

What production keeps a second copy of, where, and how to come back from each kind of
loss. Proposed 2026-12-06 (roadmap 7.12); the archive in Paris is set up since
2026-12-09 (steps 1 to 6 below), and so are the restore script and its drill; a copy off OVH is for later. [Deployment](DEPLOYMENT.md) describes what runs; this file is about losing it.

## What there is to lose

Production, 2026-12-06: 38.8k photos, 604 GB of originals (588 GB imported in
November), a 153 MB database whose dumps are 13 MB.

| Data                                      | Where today                                                    | If lost                                                                             |
| ----------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Originals (`originals/<user>/<id>.<ext>`) | `rawtisserie-photos`, GRA, 1-AZ                                | **Gone for good.** The one thing users can't give us again.                         |
| Uploaded LUTs (`luts/…`)                  | same bucket                                                    | Recipes using them stop rendering them (none uploaded yet).                         |
| Database (recipes, history, tags…)        | Postgres on the VPS; dumps in `rawtisserie-backups`, GRA, 1-AZ | Every edit, tag and collection. The originals alone are anonymous files.            |
| Renders (`renders/…`)                     | photos bucket                                                  | Rebuilt by the render queue: about a day for the whole library (1.4k/hour at best). |
| Focus maps (`focus/…`)                    | photos bucket                                                  | Measured again once `photos.focus_version` is cleared.                              |
| Uploads in progress, web assets           | VPS volume `app-data`                                          | Clients resend; the next start writes the assets.                                   |

Only originals, LUTs and the database need copies. Originals are written once, at
import (`photos/storage.ts`, a fresh key each time), and deleted only by the trash purge
(`photos/trash.ts`), so every copy can be write-once: anything that changes or deletes
one is a bug or an attack, never routine.

**Today the copies share one failure domain.** Both buckets are in the same 1-AZ region
(GRA), in the same OVH project, and the VPS holds credentials that can delete from
both. A fire in that data centre (as in SBG in 2021) takes the originals and the
database dumps at once. A mistake or a compromised VPS can delete all of them.

## The plan: three copies, three failure domains

1. **Live:** `rawtisserie-photos` (GRA, 1-AZ) and Postgres on the VPS, as today.
2. **Archive (OVH, another region):** set up 2026-12-09. OVH replicates originals and
   LUTs to a bucket in Paris (`eu-west-par`, 3-AZ), straight into Cold Archive
   (`DEEP_ARCHIVE`). Dumps are replicated the same way to a second bucket there, without the
   archive class. Nothing on the VPS can write to or delete from these buckets.
   Protects against losing the region, a bucket, a bug, a mistake or the VPS.
3. **Off OVH:** **later** (7.12, step 4). A copy with another provider, for losing the
   OVH account itself: billing, a suspension, a compromised account.

### Why OVH's replication, not a copy made from the VPS

- **No credential on the VPS reaches the archive.** OVH writes the replicas itself.
  A compromised VPS, or a bug, can delete from the live bucket, but the deletions reach
  the archive only as delete markers. The archive keeps what they hid for 59 days.
- **Minutes behind, not a day:** the archive follows each upload.
- **No code and no job to monitor** on our side, apart from a check (below).

The cost: versioning must be turned on for the live bucket. Renders are overwritten in
place, so a lifecycle rule must expire old versions there after a day. Otherwise every
re-render keeps the old file.

Replication from GRA to `eu-west-par`, straight into Cold Archive, works: see
[the test](#tested-2026-12-07). Had it not, the fallback was a nightly `rclone copy
--immutable --s3-storage-class DEEP_ARCHIVE` from the backup service, with an S3 user
that may write but not delete.

### Why Cold Archive

OVH's Cold Archive v2 (tape, Paris only) archives single objects, not whole buckets as
v1 did. So the roadmap's "one bucket per month of imports" isn't needed: one bucket
does. Its S3 class is `DEEP_ARCHIVE`.

- About €0.0017/GiB a month: about €1 for today's 604 GB, against about €8.50 in
  Standard 3-AZ. With imports at November's pace, the difference grows to hundreds of
  euros a year.
- A restore takes up to 48 hours and costs about €0.005–0.009/GiB: €3–6 for everything.
  That's acceptable, because the archive is the last resort and never serves reads.
- Billing has a 180-day minimum: an original deleted sooner pays its remaining days.
  That's cents for a deleted photo.
- Prices come from third-party summaries of OVH's price list (see Sources). Check
  them in the control panel.

Dumps are rotated after 28 days, so the 180-day minimum would bill each one six times
over. Their replica stays in Standard: 28 × 13 MB costs nothing worth counting.

### Deletions

A photo deleted for good should leave the archive too: users expect it, and the GDPR
requires it. It shouldn't leave at once, though, or a bug in the purge would reach the
copy. So delete markers are replicated, and the archive expires noncurrent versions
**59 days** after they're hidden: OVH runs lifecycle rules once a day (at midnight UTC),
so they're gone within the 60 days the privacy policy promises. That makes 30 days in
the trash and 60 more in the archive.

Dumps are the other way round: **every dump is gone within 30 days** of being made,
as the privacy policy says, in both regions. The buckets expire them themselves (rule
`expire-dumps`: after 28 days, and their hidden versions a day later), whatever the
backup script's `BACKUP_KEEP_DAYS`. Delete markers are **not** replicated to Paris:
whatever the VPS deletes, Paris keeps each dump its 28 days, which protects them better
than hidden versions kept longer would.

60 days, not 30, because restoring the oldest dump (30 days) needs the originals
purged since then. Anything the dump refers to was purged at most 30 days after it,
so 60 covers it with room to spare.

## Setting it up (OVH control panel or API)

The OVHcloud API does all of it (the `ovh-api` project skill). In v2 a bucket's id is
`<REGION>_<name>`, e.g. `GRA_rawtisserie-photos`.

### Tested 2026-12-07

On two test buckets, `rawtisserie-drtest-gra` (GRA) and `rawtisserie-drtest-par`
(`EU-WEST-PAR`), both versioned, with steps 1 to 4 below:

- **Replication GRA → `eu-west-par`:** offered as a destination
  (`…/replication/destination`), and replicas arrive **in `DEEP_ARCHIVE` directly**
  (the rule's `destination.storageClass`): no lifecycle transition needed. Seconds
  behind, once the rule had taken effect (the first uploads took about 30 s).
- **Filter:** only `originals/` was replicated, not `renders/`.
- **Deletions:** a delete as the app makes it (no version) leaves a delete marker in
  the source, which reaches the archive within seconds. The archived copy stays as a
  noncurrent version.
- **Existing objects:** the batch job (`POST /v2/…/bucket/{id}/replication/trigger`)
  copied an object written before the rule, into `DEEP_ARCHIVE` too. Its status can be
  read (`GET …/replication/trigger/{jobId}`: `CREATED`, `PREPARING`, `ACTIVE`, with
  `total`, `completed`, `failed`). It took about 2 minutes to start.
- **Restores:** requested through the API (v1 `POST …/storage/{name}/object/{key}/restore`
  or `…/version/{versionId}/restore`, `{"days": 2}`), for a current version and for one
  hidden by a delete marker; `restoreStatus.inProgress` says when it's done.
  **Checked 2026-12-08:** the current version's restore (`originals/kept.bin`) was done
  within 34 hours (`inProgress` false, readable until `expireDate`, 2 days later as
  asked); downloaded through a presigned GET, its MD5 is the source's ETag. **Checked
  2026-12-09:** the version hidden by a delete marker (`originals/to-delete.bin`,
  `1796639864.278700`) was restored too, within OVH's 48 hours (`inProgress` false,
  readable until 2026-12-11); downloaded through a presigned GET with its `versionId`,
  its MD5 is the source's ETag. So a photo deleted from the library can be brought back
  from the archive.
- **Uploads and downloads without an S3 user:** v1's `…/storage/{name}/presign` gives a
  URL for a PUT, GET or DELETE, which `curl` uses.
- **Creating a bucket** with `encryption`, `objectLock` and `tags` in one request was
  refused (400, no detail); with only name, location and versioning it worked, and
  `encryption: AES256` was then set by `PUT …/bucket/{id}` (production's buckets use
  it).

The test buckets were deleted on 2026-12-09, once both restores were checked (emptied of every version first, delete markers included: a bucket must be empty to go).

### Steps

**Done 2026-12-09**, steps 1 to 5, as written below, each read back after it was
made. The rule ids are `archive-originals` (priority 1), `archive-luts` (2) and
`archive-dumps` (whole bucket); the lifecycle rules are `expire-old-versions` (live
buckets) and `expire-hidden-versions` (Paris). Batch jobs: `94d18faf-09c7-4fd5-9d76-9a74b31ef7ff`
(photos) and `a2562247-e9a9-4282-802e-2a1dd105e91d` (dumps). OVH listed the replication
rules a few seconds after accepting them: read them back before going on. Later that
day, the dumps got their 28-day rules and stopped replicating delete markers, the
archive went to 59 days (see Deletions), and step 6 was done: user
`rawtisserie-archive-read` (id 1082161). OVH's policies don't know
`s3:GetObjectVersion`; `s3:GetObject` is what's there. The archive check's first run in
production, while the batch job was at 38,269 of 38,959: 690 originals missing.

1. **Archive bucket** `rawtisserie-originals-archive` in `EU-WEST-PAR` (Standard 3-AZ),
   in the same Public Cloud project (replication stays within one project), with
   versioning on, then encryption (`AES256`, by an update). Give no S3 user write access
   to it. Lifecycle:
   - `NoncurrentVersionExpiration` after 59 days;
   - `ExpiredObjectDeleteMarker`.
2. **Live bucket** `rawtisserie-photos`: turn versioning on. Lifecycle:
   `NoncurrentVersionExpiration` after 1 day (renders and focus maps are overwritten),
   and `ExpiredObjectDeleteMarker`.
3. **Replication** on `rawtisserie-photos`: two rules, prefixes `originals/` and
   `luts/`, destination the archive bucket, `DeleteMarkerReplication: Enabled`.
   Set the destination's `storageClass` to `DEEP_ARCHIVE` (`PUT
/v2/…/bucket/GRA_rawtisserie-photos/replication`; each rule needs an `id` and a
   `priority`).
4. **Existing objects:** replication only covers what's written afterwards. Start a
   batch replication job for the bucket (`POST …/replication/trigger`): about 604 GB,
   38.8k originals. Follow it with `GET …/replication/trigger/{jobId}`, then confirm with
   the archive check below.
5. **Dumps:** the same for `rawtisserie-backups` → `rawtisserie-backups-par`
   (`EU-WEST-PAR`, Standard, versioned), delete markers **not** replicated. Both buckets
   have the same lifecycle: `expire-dumps` (prefix `rawtisserie-`, current versions after
   28 days, noncurrent ones after 1) and `expire-delete-markers`. The source's S3 user
   can't delete versions (`s3:DeleteObject` only), so the VPS can hide dumps in GRA,
   never in Paris.
6. **A read-only S3 user** on both Paris buckets: `s3:ListBucket`,
   `s3:GetBucketLocation`, `s3:GetObject` and `s3:RestoreObject` (for restores and
   drills), nothing else. Its keys are the `ARCHIVE_S3_*` settings in `deploy/.env`.
7. **Should the live bucket move to `eu-west-par` itself?** Not now. 3-AZ costs about
   twice as much per TB and adds latency from a VPS in GRA. The archive already covers
   losing GRA's data; what it doesn't give is staying up while GRA is down. Reconsider
   when the VPS moves, or when hours of downtime matter more than the cost.

## Knowing it works (repo work, roadmap 7.12)

- **The archive check:** each night, the backup service lists `originals/` in the
  archive with the read-only user and compares it with `photos.storage_key` (photos
  older than an hour), and counts the dumps of the last two days in
  `rawtisserie-backups-par`. It writes `.archive-check`, and the monitor alerts when
  originals are missing, no dump is recent, or the check is stale
  ([Deployment](DEPLOYMENT.md#on-a-vps-deploy)). This also reports on the batch job in
  step 4, and catches a replication rule that stopped. LUTs aren't checked: built-in
  ones have rows but no file, and a stopped rule shows on originals first.
- **A restore drill, quarterly** (`restore.sh drill`, below): `drill start` asks the
  archive for 20 random originals, and for 2 deleted for good in the last 50 days (as
  undoing a deletion would). Two days later, `drill check` compares the originals'
  SHA-256 with `photos.sha256`, reads the deleted ones back, and restores Paris's latest
  dump into a scratch database (`rawtisserie_drill`, dropped after) to count its rows.
  It prints a line for the drill log below. Not run on OVH yet: the first drill is
  also the first real test of the script there (see "Not tested on OVH").

### Drill log

None yet.

## Scenarios

RPO is how much recent work can be lost; RTO is how long until it works again.

| What happens                                              | Comes back from                                                       | RPO                           | RTO                                         |
| --------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------- | ------------------------------------------- |
| A user deletes a photo by mistake                         | The trash (30 days), by the user                                      | 0                             | minutes                                     |
| A bug or a person deletes originals in the live bucket    | Live bucket's noncurrent versions (1 day), then the archive (60 days) | 0                             | minutes; 48 h from the archive              |
| The VPS is lost (disk, machine)                           | Latest dump, new VPS                                                  | ≤ 24 h of edits; no originals | hours                                       |
| `rawtisserie-photos` is lost (GRA incident)               | The archive                                                           | minutes of imports            | ~48 h restore + copy + ~1 day of re-renders |
| GRA is lost (VPS and both buckets)                        | Paris: dumps and archive                                              | ≤ 24 h of edits               | as above, plus a new VPS                    |
| The VPS is compromised (its S3 keys can delete live data) | The archive: no key on the VPS reaches it                             | ≤ 24 h                        | as above; rotate every key first            |
| The OVH account is lost or compromised                    | Nothing until the off-OVH copy exists                                 | everything                    | n/a                                         |

### The restore script

`deploy/backup/restore.sh` (in the backup service's image, with its settings) does the
steps below, so nobody writes them during an incident. From the deploy directory:

```sh
docker compose run --rm --entrypoint restore.sh backup            # its help
docker compose run --rm --entrypoint restore.sh backup originals list --since '2026-12-09 14:00:00'
```

It reads the archive as the read-only user (`ARCHIVE_S3_*`, which may also ask for
restores) and writes originals to the `target` remote: `RESTORE_S3_*` in `deploy/.env`,
set for the restore only (the bucket the library will use, and a user that can write to
it; copies are `STANDARD`). It works in `/backups/restore/` (the host's
`BACKUP_DIR/restore/`). Tested against LocalStack's S3 (versioned, `DEEP_ARCHIVE`
objects) and Postgres; see "Not tested on OVH" for what that couldn't show.

### Restoring originals from the archive

1. **Decide where the library will live:** the old bucket if it's still there, or a new
   bucket. A new bucket can be in `eu-west-par`, or in a 1-AZ region next to the
   (new) VPS. Set its lifecycle as in step 2 above, and `RESTORE_S3_*` in `.env`.
2. **Ask for the restores:** `originals request` asks for every original and LUT the
   archive has now (the live bucket is lost). `originals request --since TIME` asks only
   for those deleted since TIME, as they were then (a bug or a person deleted them; the
   archive keeps them 59 days): it also says how many still have rows in the database,
   and the others need a dump from before TIME. Check what it would take first with
   `originals list` (same arguments). One request per object, 38.8k today; each is
   readable for 7 days (`RESTORE_LIFETIME_DAYS`) once done. Wait up to 48 hours.
   Within a day of a deletion, the live bucket's own noncurrent versions are quicker
   (no restore needed).
3. **Copy them:** `originals copy` (with the same `--since`), keys unchanged. What isn't
   restored yet fails: run it again later, what's there is skipped. Point `S3_*` in
   `deploy/.env` at the bucket if it's a new one, then empty `RESTORE_S3_*`.
4. **Render again**, if the bucket is new: `docker compose stop app`, `restore.sh
rerender` (every version's render pending, focus maps cleared), `docker compose start
app`. The queue renders everything (about a day). Until then, the library shows
   photos without thumbnails.
5. **Check:** run the archive check against the new bucket (nothing missing), and open
   a few photos in the developer.

### Restoring the database

`restore.sh dump fetch [YYYY-MM-DD]` fetches a dump from `rawtisserie-backups-par` (the
latest by default) to `BACKUP_DIR/restore/paris-<day>.dump`; GRA's are fetched as in
[Deployment's backups](DEPLOYMENT.md#on-a-vps-deploy). Then `docker compose stop app`,
`restore.sh database /backups/restore/paris-<day>.dump` (in one transaction: a failure
leaves the database as it was; refused while anything else is connected), and `docker
compose start app`. A dump older than a purge brings back rows whose originals are
gone. Within the archive's 60 days, restore those too (`originals request --since`
the dump's time, above).

### Not tested on OVH

The script ran against LocalStack, not OVH: the backup service on the VPS hasn't run
it yet. Two things only OVH can show, which the first drill checks:

- **Restores through S3** (`s3:RestoreObject`, by rclone): restores were tested
  through OVH's API (2026-12-07), not through S3.
- **Hidden versions:** rclone asks for a restore only when the listing says the object
  is archived, and for old versions that's `ListObjectVersions`' storage class.
  LocalStack says `STANDARD` there, so rclone refused; AWS gives the real class, OVH is
  unknown. If the drill's deleted originals are refused that way, restore them through
  OVH's API instead (`…/object/{key}/version/{versionId}/restore`, as tested), then
  `originals copy --since` as usual.

## Later: off OVH (7.12, step 4)

A third copy with another provider guards against losing the OVH account itself. The
candidates are Scaleway Glacier, Backblaze B2 with object lock, or a Hetzner Storage
Box with snapshots. Copy monthly from the live bucket (reading the archive would need
restores), by `rclone copy --immutable` from the VPS. Its credentials must not be able to delete:
object lock, or append-only snapshots. Decide once the library grows or other people's
photos are on it, as for sign-ups (M7).

## Sources

- OVHcloud, [Cold Archive FAQ](https://docs.ovhcloud.com/en/guides/storage-and-backup/object-storage/cold-archive-faq)
  (v2 per object, `eu-west-par` only, 180 days, 48 h restores) and
  [overview](https://docs.ovhcloud.com/en/guides/storage-and-backup/object-storage/cold-archive-overview).
- OVHcloud, [asynchronous replication](https://docs.ovhcloud.com/en/guides/storage-and-backup/object-storage/s3-asynchronous-replication)
  (versioning both sides, same project, delete markers off by default, batch jobs for
  existing objects, object lock needed on both sides if on one).
- OVHcloud, [locations and storage classes](https://docs.ovhcloud.com/en/guides/storage-and-backup/object-storage/s3-location)
  (`DEEP_ARCHIVE` → Cold Archive in `eu-west-par`).
- Prices: OVHcloud's [Standard 3-AZ launch](https://www.marketscreener.com/quote/stock/OVH-GROUPE-127472031/news/OVH-Groupe-OVHcloud-launches-Object-Storage-Standard-3-AZ-in-Paris-region-offering-high-resilienc-48944807/)
  (€14/TB a month), [s3providers.com](https://s3providers.com/providers/ovhcloud-object-storage)
  and [whichdevtool.com](https://whichdevtool.com/tools/ovhcloud-object-storage/)
  summaries of the [price list](https://www.ovhcloud.com/en/public-cloud/prices/).
