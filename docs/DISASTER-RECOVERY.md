# Backups and disaster recovery

What production keeps a second copy of, where, and how to come back from each kind of
loss. Proposed 2026-12-06 (roadmap 7.12); the sections marked **to set up** aren't in
place yet. [Deployment](DEPLOYMENT.md) describes what runs; this file is about losing it.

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
2. **Archive (OVH, another region):** **to set up.** OVH replicates originals and LUTs
   to a bucket in Paris (`eu-west-par`, 3-AZ), where a lifecycle rule moves them to Cold
   Archive. Dumps are replicated the same way to a second bucket there, without the
   archive class. Nothing on the VPS can write to or delete from these buckets.
   Protects against losing the region, a bucket, a bug, a mistake or the VPS.
3. **Off OVH:** **later** (7.12, step 4). A copy with another provider, for losing the
   OVH account itself: billing, a suspension, a compromised account.

### Why OVH's replication, not a copy made from the VPS

- **No credential on the VPS reaches the archive.** OVH writes the replicas itself.
  A compromised VPS, or a bug, can delete from the live bucket, but the deletions reach
  the archive only as delete markers. The archive keeps what they hid for 60 days.
- **Minutes behind, not a day:** the archive follows each upload.
- **No code and no job to monitor** on our side, apart from a check (below).

The cost: versioning must be turned on for the live bucket. Renders are overwritten in
place, so a lifecycle rule must expire old versions there after a day. Otherwise every
re-render keeps the old file.

**Fallback:** OVH might refuse to replicate from a 1-AZ region to a 3-AZ one, or a
replica might fail to move to Cold Archive. In either case, the backup service copies
originals each night instead: `rclone copy --immutable --s3-storage-class
DEEP_ARCHIVE`, with an S3 user that may write but not delete. The archive bucket then
uses object lock instead, and deletions aren't followed (see below). This is size S.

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

Dumps are rotated after 30 days, so the 180-day minimum would bill each one six times
over. Their replica stays in Standard: 30 × 13 MB costs nothing worth counting.

### Deletions

A photo deleted for good should leave the archive too: users expect it, and the GDPR
requires it. It shouldn't leave at once, though, or a bug in the purge would reach the
copy. So delete markers are replicated, and the archive expires noncurrent versions
**60 days** after they're hidden. That makes 30 days in the trash and 60 more in the
archive.

60 days, not 30, because restoring the oldest dump (30 days) needs the originals
purged since then. Anything the dump refers to was purged at most 30 days after it,
so 60 covers it with room to spare.

## Setting it up (OVH control panel or API)

Try it on a pair of test buckets first (steps 1 to 5 with a few files), to check what
the documentation leaves open: replication from GRA 1-AZ to `eu-west-par`, replicas
landing in Cold Archive (or moved there by the lifecycle), replicated delete markers,
and a restore. **S** The OVHcloud API does all of it (the `ovh-api` project skill).

1. **Archive bucket** `rawtisserie-originals-archive` in `eu-west-par` (Standard 3-AZ),
   in the same Public Cloud project (replication stays within one project), with
   versioning on. Give no S3 user write access to it. Lifecycle:
   - transition current versions to `DEEP_ARCHIVE` after 0 days;
   - `NoncurrentVersionExpiration` after 60 days;
   - `ExpiredObjectDeleteMarker`.
2. **Live bucket** `rawtisserie-photos`: turn versioning on. Lifecycle:
   `NoncurrentVersionExpiration` after 1 day (renders and focus maps are overwritten),
   and `ExpiredObjectDeleteMarker`.
3. **Replication** on `rawtisserie-photos`: two rules, prefixes `originals/` and
   `luts/`, destination the archive bucket, `DeleteMarkerReplication: Enabled`.
   Set the destination's `storageClass` to `DEEP_ARCHIVE`: the v2 API
   (`PUT /v2/publicCloud/project/{projectId}/storage/object/bucket/rawtisserie-photos/replication`)
   accepts it, though the replication guide lists only Standard classes. If it's refused,
   replicas arrive as Standard and step 1's lifecycle moves them.
4. **Existing objects:** replication only covers what's written afterwards. Start a
   batch replication job for the bucket (console "Replicate existing objects", or `POST
/cloud/project/{serviceName}/region/GRA/storage/rawtisserie-photos/job/replication`):
   about 604 GB. Jobs report no status, so check its result with the archive check
   below.
5. **Dumps:** the same for `rawtisserie-backups` → `rawtisserie-backups-par`
   (`eu-west-par`, Standard, versioned, `NoncurrentVersionExpiration` 30 days), with
   versioning on the source and delete markers replicated. The backup script deletes
   dumps after 30 days, so the replica keeps them for 60.
6. **A read-only S3 user** on both Paris buckets (list and read only), for the check
   and for restores. Its keys go into `deploy/.env`.
7. **Should the live bucket move to `eu-west-par` itself?** Not now. 3-AZ costs about
   twice as much per TB and adds latency from a VPS in GRA. The archive already covers
   losing GRA's data; what it doesn't give is staying up while GRA is down. Reconsider
   when the VPS moves, or when hours of downtime matter more than the cost.

## Knowing it works (repo work, roadmap 7.12)

- **The archive check (S):** each night, the backup service lists `originals/` in the
  archive with the read-only user and compares it with `photos.storage_key` (photos
  older than an hour). It writes `.last-archive-check` with the count missing, and the
  monitor alerts when any are missing or the check is stale. This also reports on the
  batch job in step 4, and catches a replication rule that stopped.
- **A restore drill (S), quarterly, scripted:** restore 20 random originals from the
  archive (`rclone backend restore … -o lifetime=2`). Two days later, fetch them and
  compare their SHA-256 with `photos.sha256`. Also restore the latest replicated dump
  into a scratch database and count its rows. Log the date and the result here.
- The restore scripts under **Scenarios** live in `deploy/backup/` (M), so nobody
  writes them in the middle of an incident.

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

### Restoring originals from the archive

Use the read-only user, then a temporary one that can write to the new bucket.

1. **Decide where the library will live:** the old bucket if it's still there, or a new
   bucket. A new bucket can be in `eu-west-par`, or in a 1-AZ region next to the
   (new) VPS. Set its lifecycle as in step 2 above.
2. **Ask for a restore of every current version** under `originals/` and `luts/`: `rclone
backend restore archive:rawtisserie-originals-archive/originals -o priority=Standard
-o lifetime=7`. To undo a bad deletion, ask for the noncurrent versions hidden since
   the incident instead (`--s3-versions`, or the API's `ListObjectVersions`). That's one
   request per object, 38.8k today. Wait up to 48 hours.
3. **Copy them to the live bucket:** `rclone copy archive:… live:… --checksum`, keys
   unchanged. Point `S3_*` in `deploy/.env` at it if it's a new bucket.
4. **Render again:** stop the app, then run `UPDATE versions SET render_status =
'pending'` and `UPDATE photos SET focus_version = NULL`, then start it. The queue
   renders everything (about a day). Until then, the library shows photos without
   thumbnails.
5. **Check:** run the archive check against the new bucket (nothing missing), and open
   a few photos in the developer.

### Restoring the database

As in [Deployment's backups](DEPLOYMENT.md#on-a-vps-deploy). If GRA is lost, fetch the
dump from `rawtisserie-backups-par` instead. A dump older than a purge brings back rows
whose originals are gone. Within the archive's 60 days, restore those noncurrent
versions too (step 2 above).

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
