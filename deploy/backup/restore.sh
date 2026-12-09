#!/bin/sh
# Restores from the archive in Paris, and the quarterly restore drill
# (docs/DISASTER-RECOVERY.md, "Scenarios" and "Knowing it works"). Written ahead so
# nobody writes them during an incident. Runs in the backup service's image (rclone,
# psql, pg_restore), with its configuration, from the deploy directory:
#
#   docker compose run --rm --entrypoint restore.sh backup <command> [arguments]
#
# Remotes: `archive` is the read-only user of both Paris buckets (ARCHIVE_S3_*), which
# may also ask for restores; `target` is where originals are copied back to
# (RESTORE_S3_*: the bucket the library will use, and a user that can write to it, set
# in .env for the restore only).
#
# Originals (and uploaded LUTs) are in Cold Archive: a restore makes a copy readable
# for a few days, within 48 hours. So restoring is two commands, a day or two apart:
#
#   originals list    [--since TIME]  what would be restored
#   originals request [--since TIME]  asks the archive for them
#   originals copy    [--since TIME]  copies what's readable to the target; run it
#                                     again until nothing is left
#
# Without --since: every original and LUT the archive has now (the live bucket is
# lost). With --since: only those deleted since TIME, as they were then (a bug or a
# person deleted them: the archive keeps them 59 days). TIME is rclone's
# --s3-version-at: "2026-12-09 14:00:00" (UTC), RFC 3339, or a duration ago ("3d").
#
#   dump fetch [DAY]           fetches Paris's dump of DAY (YYYY-MM-DD; the latest
#                              by default) to /backups/restore/
#   database FILE              restores a dump over the database; the app must be
#                              stopped (refused while anything else is connected)
#   rerender                   queues every render and focus map again, after
#                              originals came back to a new bucket (app stopped too)
#
#   drill start                asks the archive for 20 random originals, and 2 deleted
#                              for good in the last 50 days (hidden versions)
#   drill check                two days later: compares the originals with the
#                              database's SHA-256, reads the deleted ones, and restores
#                              Paris's latest dump into a scratch database to count
#                              its rows
set -eu

work=/backups/restore
drill=/backups/drill
lifetime=${RESTORE_LIFETIME_DAYS:-7}

say() { echo "restore: $*"; }
fail() {
  echo "restore: $*" >&2
  exit 1
}

need_archive() {
  [ -n "${ARCHIVE_S3_BUCKET:-}" ] || fail "ARCHIVE_S3_BUCKET isn't set (deploy/.env)"
}

# The archive bucket as it is now, or as it was at $1: an option of this remote only,
# since rclone refuses to write anywhere in --s3-version-at mode.
archive_at() {
  if [ -n "$1" ]; then
    echo "archive,version_at='$1':$ARCHIVE_S3_BUCKET"
  else
    echo "archive:$ARCHIVE_S3_BUCKET"
  fi
}

# The archive's originals and LUTs (keys from the bucket's root), now or at $1.
archived_keys() {
  rclone lsf -R --files-only --fast-list --include '/originals/**' --include '/luts/**' \
    "$(archive_at "$1")" | sort -u
}

# Writes the keys to restore to $work/keys (see the top), and says how many.
list_keys() {
  since=$1
  mkdir -p "$work"
  if [ -z "$since" ]; then
    archived_keys "" > "$work/keys"
    say "$(wc -l < "$work/keys") originals and LUTs in the archive"
    return
  fi
  archived_keys "$since" > "$work/then"
  archived_keys "" > "$work/now"
  comm -23 "$work/then" "$work/now" > "$work/keys"
  say "$(wc -l < "$work/keys") deleted since $since, of $(wc -l < "$work/then") then"
  # Whether the database still has their rows: if not, they need a dump from before.
  psql -XAt -v ON_ERROR_STOP=1 -c 'SELECT storage_key FROM photos' \
    | sed 's|^|originals/|' | sort -u > "$work/referenced"
  referenced=$(comm -12 "$work/keys" "$work/referenced" | wc -l)
  say "$referenced of them still in the database; the others need a dump from before $since"
}

originals() {
  need_archive
  action=${1:-}
  shift || true
  since=
  if [ "${1:-}" = --since ]; then
    [ -n "${2:-}" ] || fail '--since needs a time'
    since=$2
  elif [ -n "${1:-}" ]; then
    fail "unknown argument: $1"
  fi
  case $action in
    list)
      list_keys "$since"
      head -20 "$work/keys"
      ;;
    request)
      list_keys "$since"
      [ -s "$work/keys" ] || fail 'nothing to restore'
      # One request per object; the archive keeps each readable for $lifetime days.
      rclone backend restore --files-from "$work/keys" "$(archive_at "$since")" \
        -o lifetime="$lifetime" > "$work/requested.json"
      failed=$(jq '[.[] | select(.Status != "OK")] | length' "$work/requested.json")
      say "$(jq length "$work/requested.json") restores asked for, $failed refused" \
        "(readable for $lifetime days once done, within 48 hours)"
      jq -r '.[] | select(.Status != "OK") | "restore: refused: \(.Remote): \(.Status)"' \
        "$work/requested.json" | head -10
      ;;
    copy)
      [ -n "${RESTORE_S3_BUCKET:-}" ] || fail "RESTORE_S3_BUCKET isn't set (deploy/.env)"
      list_keys "$since"
      [ -s "$work/keys" ] || fail 'nothing to copy'
      # Keys unchanged. What isn't restored yet fails without retries: run it again
      # later, what's already there is skipped.
      if rclone copy --files-from "$work/keys" --checksum --retries 1 --low-level-retries 2 \
        --transfers 8 --stats-one-line --stats 1m \
        "$(archive_at "$since")" "target:$RESTORE_S3_BUCKET"; then
        say "all $(wc -l < "$work/keys") copied to $RESTORE_S3_BUCKET"
      else
        fail 'some failed (not restored yet?): run it again later'
      fi
      ;;
    *) fail 'originals list|request|copy [--since TIME]' ;;
  esac
}

# The dump of $1 (YYYY-MM-DD) in Paris, or the latest one, to $work. Not named
# rawtisserie-*.dump here: the backup service moves those to its bucket.
fetch_dump() {
  [ -n "${ARCHIVE_DUMPS_BUCKET:-}" ] || fail "ARCHIVE_DUMPS_BUCKET isn't set (deploy/.env)"
  name=
  if [ -n "${1:-}" ]; then
    name="rawtisserie-$1.dump"
  else
    name=$(rclone lsf --files-only --include 'rawtisserie-*.dump' \
      "archive:$ARCHIVE_DUMPS_BUCKET" | sort | tail -1)
    [ -n "$name" ] || fail "no dump in $ARCHIVE_DUMPS_BUCKET"
  fi
  mkdir -p "$work"
  fetched="$work/paris-${name#rawtisserie-}"
  rm -f "$fetched"
  # rclone copyto succeeds when there's nothing to copy: check the file came.
  rclone copyto "archive:$ARCHIVE_DUMPS_BUCKET/$name" "$fetched" && [ -s "$fetched" ] \
    || fail "couldn't fetch $name from $ARCHIVE_DUMPS_BUCKET"
}

# Refuses while anything but us is connected to the database (the app should be stopped).
alone() {
  others=$(psql -XAt -v ON_ERROR_STOP=1 -c "SELECT count(*) FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()")
  [ "$others" = 0 ] \
    || fail "$others other connections to the database: docker compose stop app, then again"
}

database() {
  file=${1:-}
  [ -f "$file" ] || fail "database FILE: no dump at '$file'"
  alone
  # In one transaction: a failure leaves the database as it was.
  pg_restore --clean --if-exists --single-transaction --exit-on-error --no-owner \
    -d "$PGDATABASE" "$file"
  say "restored $file: $(psql -XAt -c 'SELECT count(*) FROM photos') photos," \
    "$(psql -XAt -c 'SELECT count(*) FROM versions') versions"
}

rerender() {
  alone
  psql -X -v ON_ERROR_STOP=1 -c "UPDATE versions SET render_status = 'pending'" \
    -c 'UPDATE photos SET focus_version = NULL'
  say 'renders and focus maps queued: start the app'
}

# Asks for the restores in $drill/keys from $1 (the remote), and fails on any refused.
request_drill() {
  rclone backend restore --files-from "$drill/keys" "$1" -o lifetime=4 > "$drill/requested.json"
  jq -r '.[] | select(.Status != "OK") | "restore: refused: \(.Remote): \(.Status)"' \
    "$drill/requested.json"
  failed=$(jq '[.[] | select(.Status != "OK")] | length' "$drill/requested.json")
  [ "$failed" = 0 ] || fail "drill: $failed of $(wc -l < "$drill/keys") restores refused"
}

drill_start() {
  need_archive
  mkdir -p "$drill"
  date -u +%F > "$drill/started"
  # Current originals, old enough to be archived: key and SHA-256 per line.
  psql -XAt -F ' ' -v ON_ERROR_STOP=1 -c "SELECT 'originals/' || storage_key, sha256
    FROM photos WHERE created_at < now() - interval '1 day' ORDER BY random() LIMIT 20" \
    > "$drill/originals"
  [ -s "$drill/originals" ] || fail 'no photos to try'
  cut -d ' ' -f 1 "$drill/originals" > "$drill/keys"
  request_drill "archive:$ARCHIVE_S3_BUCKET"
  say "drill: $(wc -l < "$drill/keys") originals asked for"
  # And two deleted for good in the last 50 days, as they were then (a hidden version,
  # as when undoing a deletion), if there are any. DRILL_DELETED_SINCE: another time.
  then=${DRILL_DELETED_SINCE:-$(date -u -d "@$(($(date -u +%s) - 50 * 86400))" '+%Y-%m-%d %H:%M:%S')}
  archived_keys "$then" > "$drill/then"
  archived_keys "" > "$drill/now"
  comm -23 "$drill/then" "$drill/now" | grep '^originals/' | shuf -n 2 > "$drill/keys" || true
  if [ -s "$drill/keys" ]; then
    echo "$then" > "$drill/hidden-at"
    cp "$drill/keys" "$drill/hidden"
    request_drill "$(archive_at "$then")"
    say "drill: $(wc -l < "$drill/keys") deleted ones asked for, as they were at $then"
  else
    say 'drill: nothing deleted for good in the last 50 days to try'
  fi
  say 'drill: run drill check in two days'
}

# Fetches $2 from the remote $1 and prints its SHA-256 (nothing if it can't be read).
fetch_sha() {
  if rclone cat "$1/$2" > /tmp/drill-file 2>/dev/null; then
    sha256sum /tmp/drill-file | cut -d ' ' -f 1
  fi
}

drill_check() {
  need_archive
  [ -s "$drill/originals" ] || fail 'no drill started (drill start)'
  started=$(cat "$drill/started")
  total=$(wc -l < "$drill/originals")
  matched=0
  while read -r key sha; do
    if [ "$(fetch_sha "archive:$ARCHIVE_S3_BUCKET" "$key")" = "$sha" ]; then
      matched=$((matched + 1))
    else
      say "drill: $key doesn't match (not restored yet, or gone)"
    fi
  done < "$drill/originals"
  say "drill: $matched of $total originals match the database's SHA-256"

  # Deleted ones have no row left: they pass if they can be read. Their hash is
  # usually in deleted_originals (not when their account was deleted).
  hidden=0
  read_hidden=0
  if [ -s "$drill/hidden" ]; then
    hidden=$(wc -l < "$drill/hidden")
    remote=$(archive_at "$(cat "$drill/hidden-at")")
    while read -r key; do
      sha=$(fetch_sha "$remote" "$key")
      if [ -n "$sha" ]; then
        read_hidden=$((read_hidden + 1))
        known=$(psql -XAt -c "SELECT count(*) FROM deleted_originals WHERE sha256 = '$sha'")
        say "drill: deleted $key read back ($known in deleted_originals)"
      else
        say "drill: deleted $key can't be read (not restored yet?)"
      fi
    done < "$drill/hidden"
  fi

  fetch_dump ""
  scratch=rawtisserie_drill
  dropdb --if-exists "$scratch"
  createdb "$scratch"
  counts=
  if pg_restore --no-owner --exit-on-error -d "$scratch" "$fetched"; then
    counts=$(psql -XAt -d "$scratch" -c "SELECT (SELECT count(*) FROM users) || ' users, '
      || (SELECT count(*) FROM photos) || ' photos, '
      || (SELECT count(*) FROM versions) || ' versions, '
      || (SELECT count(*) FROM history_entries) || ' history entries'")
    live=$(psql -XAt -c 'SELECT count(*) FROM photos')
    say "drill: $(basename "$fetched") restored: $counts (live: $live photos)"
  else
    say "drill: $(basename "$fetched") failed to restore"
  fi
  dropdb --if-exists "$scratch"
  rm -f "$fetched" /tmp/drill-file

  if [ "$matched" = "$total" ] && [ "$read_hidden" = "$hidden" ] && [ -n "$counts" ]; then
    say "drill: passed. For docs/DISASTER-RECOVERY.md's drill log:"
    echo "- $(date -u +%F) (started $started): $matched/$total originals match the" \
      "database, $read_hidden/$hidden deleted ones read back;" \
      "$(basename "$fetched" | sed 's/^paris-//') from Paris restored: $counts."
    rm -f "$drill"/*
  else
    fail 'drill: failed (see above). Run drill check again once restores are done.'
  fi
}

command=${1:-}
shift || true
case $command in
  originals) originals "$@" ;;
  dump)
    [ "${1:-}" = fetch ] || fail 'dump fetch [YYYY-MM-DD]'
    fetch_dump "${2:-}"
    say "fetched $fetched; restore it with: database $fetched"
    ;;
  database) database "${1:-}" ;;
  rerender) rerender ;;
  drill)
    case ${1:-} in
      start) drill_start ;;
      check) drill_check ;;
      *) fail 'drill start|check' ;;
    esac
    ;;
  *) sed -n '2,/^set -eu/p' "$0" | sed '$d; s/^# \{0,1\}//' && exit 1 ;;
esac
