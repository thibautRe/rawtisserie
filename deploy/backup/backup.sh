#!/bin/sh
# Nightly database dumps for deploy/compose.yaml's `backup` service. Once a day, from
# BACKUP_HOUR (UTC) on, dumps the database to /backups/rawtisserie-YYYY-MM-DD.dump
# (pg_dump's custom format, for pg_restore). A day missed while the machine was down is
# caught up on start.
#
# With BACKUP_S3_BUCKET set, dumps are moved to that bucket (rclone's `offsite` remote,
# configured by the environment): deleted here once uploaded, so the disk only ever
# holds the dump being made. Dumps older than BACKUP_KEEP_DAYS are deleted from the
# bucket. A failed upload is retried every 10 minutes until it goes through, the dump
# staying here meanwhile. Without a bucket, dumps stay here for BACKUP_KEEP_DAYS.
#
# /backups/.last-dump holds the day of the last dump (the dump itself may be gone),
# and /backups/.last-success the time (epoch seconds) the last one was safe: uploaded,
# or written without a bucket. The monitor service alerts when that gets old.
#
# With ARCHIVE_S3_BUCKET set (the copy of originals in another region, which the server
# never writes to: OVH replicates to it), once a day after the dump is safe, the archive
# check lists the archive's `originals/` (the `archive` remote: a user that can only
# read it) and compares them with the database's photos older than an hour. With
# ARCHIVE_DUMPS_BUCKET, it also counts the dumps of the last two days there. It writes
# /backups/.archive-check: the time (epoch seconds), the originals missing, those
# checked and the recent dumps; the monitor alerts on missing ones and on a stale check.
set -eu

# What's to upload: empty on start (to check the configuration), the dump otherwise.
pending=/backups/.upload-pending
last_dump=/backups/.last-dump
last_success=/backups/.last-success
archive_day=/backups/.archive-check-day

# Steps are chained with && because `set -e` doesn't apply inside `backup || …`.
backup() {
  day=$(date -u +%F)
  file="/backups/rawtisserie-$day.dump"
  rm -f "$file.part"
  pg_dump --format=custom --file="$file.part" \
    && mv "$file.part" "$file" \
    && echo "$day" > "$last_dump" \
    && echo "backup: wrote $file ($(du -h "$file" | cut -f1))" \
    && find /backups -name 'rawtisserie-*.dump' -mtime +"$BACKUP_KEEP_DAYS" -print -delete \
    | sed 's/^/backup: deleted /' \
    && if [ -n "${BACKUP_S3_BUCKET:-}" ]; then echo "$file" > "$pending"; else date -u +%s > "$last_success"; fi
}

# Moves the dumps here to the bucket (rclone deletes each once it's uploaded and
# checked), then deletes the bucket's old ones.
upload() {
  remote="offsite:$BACKUP_S3_BUCKET"
  rclone move /backups "$remote" --include 'rawtisserie-*.dump' \
    && rclone delete "$remote" --include 'rawtisserie-*.dump' --min-age "${BACKUP_KEEP_DAYS}d" \
    && if [ -s "$pending" ]; then date -u +%s > "$last_success"; fi \
    && rm "$pending" \
    && echo "backup: moved to $remote"
}

# Lists the archive and compares (see the top). The day goes to $archive_day once done.
archive_check() {
  tmp=/tmp/archive-check
  mkdir -p "$tmp"
  rclone lsf -R --files-only --fast-list "archive:$ARCHIVE_S3_BUCKET/originals" > "$tmp/archived" \
    && psql -XAt -v ON_ERROR_STOP=1 \
      -c "SELECT storage_key FROM photos WHERE created_at < now() - interval '1 hour'" > "$tmp/wanted" \
    && dumps=0 \
    && if [ -n "${ARCHIVE_DUMPS_BUCKET:-}" ]; then
      rclone lsf --files-only --max-age 2d --include 'rawtisserie-*.dump' \
        "archive:$ARCHIVE_DUMPS_BUCKET" > "$tmp/dumps" && dumps=$(wc -l < "$tmp/dumps")
    else dumps=-1; fi \
    && sort -u "$tmp/archived" > "$tmp/archived.sorted" \
    && sort -u "$tmp/wanted" > "$tmp/wanted.sorted" \
    && comm -23 "$tmp/wanted.sorted" "$tmp/archived.sorted" > "$tmp/missing" \
    && missing=$(wc -l < "$tmp/missing") \
    && checked=$(wc -l < "$tmp/wanted.sorted") \
    && echo "$(date -u +%s) $missing $checked $dumps" > /backups/.archive-check \
    && date -u +%F > "$archive_day" \
    && echo "backup: archive check: $missing of $checked originals missing, $dumps recent dumps" \
    && head -5 "$tmp/missing" | sed 's/^/backup: not archived: originals\//'
}

# Whether today's archive check is still to be made: after the dump, once it's safe.
archive_due() {
  [ -n "${ARCHIVE_S3_BUCKET:-}" ] \
    && [ "$(date -u +%H)" -ge "$BACKUP_HOUR" ] \
    && [ "$(cat "$last_dump" 2>/dev/null)" = "$(date -u +%F)" ] \
    && [ ! -f "$pending" ] \
    && [ "$(cat "$archive_day" 2>/dev/null)" != "$(date -u +%F)" ]
}

# Whether today's dump is still to be made.
due() {
  day=$(date -u +%F)
  [ "$(date -u +%H)" -ge "$BACKUP_HOUR" ] \
    && [ "$(cat "$last_dump" 2>/dev/null)" != "$day" ] \
    && [ ! -f "/backups/rawtisserie-$day.dump" ]
}

# PID 1 in its container: stop on SIGTERM (compose stop) and SIGINT instead of being killed.
trap 'exit 0' TERM INT

# On start too, so that a configuration mistake shows in the logs right away.
if [ -n "${BACKUP_S3_BUCKET:-}" ]; then touch "$pending"; fi

while true; do
  if due; then
    backup || echo "backup: failed, retrying in 10 minutes"
  fi
  if [ -f "$pending" ]; then
    upload || echo "backup: upload failed, retrying in 10 minutes"
  fi
  if archive_due; then
    archive_check || echo "backup: archive check failed, retrying in 10 minutes"
  fi
  # In the background, so that the trap runs during the wait.
  sleep 600 &
  wait $!
done
