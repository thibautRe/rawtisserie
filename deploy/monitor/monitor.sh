#!/bin/sh
# Alerts for deploy/compose.yaml's `monitor` service: every CHECK_MINUTES, checks the
# machine and the app, and pushes a notification to NTFY_URL (an ntfy topic, e.g.
# https://ntfy.sh/<a long random name>) when something goes wrong, again every
# REMIND_HOURS while it stays wrong, and once more when it's back to normal.
#
# - disk: the filesystem holding /backups (BACKUP_DIR, on a single-disk VPS the disk
#   Postgres is on too) used above DISK_ALERT_PERCENT;
# - memory: above MEMORY_ALERT_PERCENT used (MemAvailable), or swap above SWAP_ALERT_PERCENT;
# - load: the 15-minute load average above LOAD_ALERT_PER_CPU per CPU;
# - app: /api/health not answering twice in a row;
# - backups: none safe (BACKUP_DIR/.last-success, see backup.sh) for BACKUP_MAX_AGE_HOURS;
# - archive (with ARCHIVE_S3_BUCKET): the archive check (BACKUP_DIR/.archive-check, see
#   backup.sh) found originals missing or, with ARCHIVE_DUMPS_BUCKET, no recent dump, or
#   hasn't succeeded for ARCHIVE_MAX_AGE_HOURS;
# - reboot: a newer kernel installed than the one running (/boot's `vmlinuz` link),
#   reminded once a day at low priority.
#
# Memory and load come from /proc, which shows the whole machine's. It also sends a
# notification when it starts (so a wrong topic shows at once) and a summary every
# Monday, so its silence means all is well rather than that it died.
set -eu

# PID 1 in its container: stop on SIGTERM (compose stop) and SIGINT instead of being killed.
trap 'exit 0' TERM INT

if [ -z "${NTFY_URL:-}" ]; then
  # Idle rather than exit, which would restart it in a loop.
  echo "monitor: NTFY_URL isn't set in .env: no alerts"
  while true; do sleep 86400 & wait $!; done
fi
NAME=${MONITOR_NAME:-rawtisserie}
CHECK_MINUTES=${CHECK_MINUTES:-5}
REMIND_HOURS=${REMIND_HOURS:-6}
DISK_ALERT_PERCENT=${DISK_ALERT_PERCENT:-80}
MEMORY_ALERT_PERCENT=${MEMORY_ALERT_PERCENT:-90}
SWAP_ALERT_PERCENT=${SWAP_ALERT_PERCENT:-50}
LOAD_ALERT_PER_CPU=${LOAD_ALERT_PER_CPU:-2}
BACKUP_MAX_AGE_HOURS=${BACKUP_MAX_AGE_HOURS:-26}
ARCHIVE_MAX_AGE_HOURS=${ARCHIVE_MAX_AGE_HOURS:-50}
APP_HEALTH_URL=${APP_HEALTH_URL:-http://app:4000/api/health}
STATE=/state
mkdir -p "$STATE"
# Failures before a restart (the machine's or Docker's) aren't in a row with the next.
rm -f "$STATE/app-failures"
started=$(date +%s)

# notify TITLE MESSAGE PRIORITY TAGS
notify() {
  title=$1
  set -- -fsS --max-time 20 -o /dev/null -H "Title: [$NAME] $1" -H "Priority: $3" -H "Tags: $4" -d "$2"
  if [ -n "${NTFY_TOKEN:-}" ]; then set -- "$@" -H "Authorization: Bearer $NTFY_TOKEN"; fi
  curl "$@" "$NTFY_URL" || echo "monitor: could not notify ($title)"
}

# alert KEY ACTIVE TITLE MESSAGE [PRIORITY] [REMIND_HOURS]: notifies when ACTIVE (1)
# starts, every REMIND_HOURS while it lasts, and when it stops.
alert() {
  file="$STATE/$1"
  now=$(date +%s)
  if [ "$2" = 1 ]; then
    if [ ! -f "$file" ] || [ $((now - $(cat "$file"))) -ge $((${6:-$REMIND_HOURS} * 3600)) ]; then
      echo "monitor: $3: $4"
      notify "$3" "$4" "${5:-high}" warning && echo "$now" > "$file"
    fi
  elif [ -f "$file" ]; then
    echo "monitor: resolved: $3: $4"
    notify "Resolved: $3" "$4" default white_check_mark && rm "$file"
  fi
}

# over VALUE LIMIT: 1 if VALUE (a decimal) is above LIMIT.
over() { awk -v v="$1" -v l="$2" 'BEGIN { print (v > l) ? 1 : 0 }'; }

meminfo() { awk -v k="$1:" '$1 == k { print $2 }' /proc/meminfo; }

measure() {
  disk=$(df -P /backups | awk 'NR == 2 { sub("%", "", $5); print $5 }')
  disk_free=$(df -Ph /backups | awk 'NR == 2 { print $4 }')
  mem_total=$(meminfo MemTotal)
  memory=$(( (mem_total - $(meminfo MemAvailable)) * 100 / mem_total ))
  swap_total=$(meminfo SwapTotal)
  swap=0
  if [ "$swap_total" -gt 0 ]; then swap=$(( (swap_total - $(meminfo SwapFree)) * 100 / swap_total )); fi
  cpus=$(nproc)
  load=$(cut -d' ' -f3 /proc/loadavg)
  backup_age=-1
  if [ -f /backups/.last-success ]; then backup_age=$(( ($(date +%s) - $(cat /backups/.last-success)) / 3600 )); fi
  # time, originals missing, checked, recent dumps (-1: not checked)
  archive_age=-1; archive_missing=0; archive_checked=0; archive_dumps=-1
  if [ -s /backups/.archive-check ]; then
    read -r archive_time archive_missing archive_checked archive_dumps < /backups/.archive-check
    archive_age=$(( ($(date +%s) - archive_time) / 3600 ))
  fi
  running=$(uname -r)
  installed=$(readlink /host-boot/vmlinuz 2>/dev/null | sed 's/^vmlinuz-//')
}

summary() {
  backup="never yet"
  if [ "$backup_age" -ge 0 ]; then backup="${backup_age} h ago"; fi
  archive=""
  if [ -n "${ARCHIVE_S3_BUCKET:-}" ]; then
    if [ "$archive_age" -ge 0 ]; then
      archive=" Archive: ${archive_missing} of ${archive_checked} originals missing, checked ${archive_age} h ago."
    else archive=" Archive: not checked yet."; fi
  fi
  echo "Disk ${disk} % used (${disk_free} free), memory ${memory} %, swap ${swap} %, load ${load} on ${cpus} CPUs, last backup ${backup}.${archive}"
}

check() {
  measure
  alert disk "$( [ "$disk" -gt "$DISK_ALERT_PERCENT" ] && echo 1 || echo 0)" \
    "Disk ${disk} % full" "Only ${disk_free} left (alert above ${DISK_ALERT_PERCENT} %)."
  alert memory "$( [ "$memory" -gt "$MEMORY_ALERT_PERCENT" ] && echo 1 || echo 0)" \
    "Memory ${memory} % used" "Alert above ${MEMORY_ALERT_PERCENT} %. Swap ${swap} %."
  alert swap "$( [ "$swap" -gt "$SWAP_ALERT_PERCENT" ] && echo 1 || echo 0)" \
    "Swap ${swap} % used" "Alert above ${SWAP_ALERT_PERCENT} %. Memory ${memory} %."
  alert load "$(over "$load" "$(awk -v c="$cpus" -v f="$LOAD_ALERT_PER_CPU" 'BEGIN { print c * f }')")" \
    "Load ${load}" "15-minute load average, on ${cpus} CPUs (alert above ${LOAD_ALERT_PER_CPU} per CPU)."

  if curl -fsS --max-time 10 -o /dev/null "$APP_HEALTH_URL" 2>/dev/null; then
    rm -f "$STATE/app-failures"
    alert app 0 "App not answering" "$APP_HEALTH_URL answers again."
  else
    failures=$(( $(cat "$STATE/app-failures" 2>/dev/null || echo 0) + 1 ))
    echo "$failures" > "$STATE/app-failures"
    if [ "$failures" -ge 2 ]; then
      alert app 1 "App not answering" "$APP_HEALTH_URL failed ${failures} checks in a row." urgent
    fi
  fi

  # Without any yet (a new machine), counted from when the monitor started.
  stale=0
  if [ "$backup_age" -ge "$BACKUP_MAX_AGE_HOURS" ]; then stale=1; fi
  if [ "$backup_age" -lt 0 ] && [ $(( $(date +%s) - started )) -ge $((BACKUP_MAX_AGE_HOURS * 3600)) ]; then stale=1; fi
  alert backup "$stale" "No backup for ${BACKUP_MAX_AGE_HOURS} h" \
    "Last safe backup: $( [ "$backup_age" -ge 0 ] && echo "${backup_age} h ago" || echo "none yet"). See: docker compose logs backup"

  if [ -n "${ARCHIVE_S3_BUCKET:-}" ]; then
    stale=0
    if [ "$archive_age" -ge "$ARCHIVE_MAX_AGE_HOURS" ]; then stale=1; fi
    if [ "$archive_age" -lt 0 ] && [ $(( $(date +%s) - started )) -ge $((ARCHIVE_MAX_AGE_HOURS * 3600)) ]; then stale=1; fi
    alert archive-stale "$stale" "Archive not checked for ${ARCHIVE_MAX_AGE_HOURS} h" \
      "Last check: $( [ "$archive_age" -ge 0 ] && echo "${archive_age} h ago" || echo "none yet"). See: docker compose logs backup"
    alert archive-missing "$( [ "$archive_missing" -gt 0 ] && echo 1 || echo 0)" \
      "${archive_missing} originals not archived" \
      "Of ${archive_checked} photos, in the last check. Replication may have stopped: see docs/DISASTER-RECOVERY.md." high 24
    alert archive-dumps "$( [ "$archive_dumps" = 0 ] && echo 1 || echo 0)" \
      "No recent dump in the archive" "No dump of the last two days in ${ARCHIVE_DUMPS_BUCKET}." high 24
  fi

  alert reboot "$( [ -n "$installed" ] && [ "$installed" != "$running" ] && echo 1 || echo 0)" \
    "Reboot needed" "Kernel ${installed} is installed, ${running} is running." low 24

  # Mondays from 8:00 UTC, once.
  week=$(date -u +%G-%V)
  if [ "$(date -u +%u)" = 1 ] && [ "$(date -u +%H)" -ge 8 ] && [ "$(cat "$STATE/summary" 2>/dev/null)" != "$week" ]; then
    notify "Weekly check" "$(summary)" low bar_chart && echo "$week" > "$STATE/summary"
  fi
}

measure
notify "Monitoring started" "$(summary)" low eyes
echo "monitor: started. $(summary)"

while true; do
  check || echo "monitor: check failed"
  # In the background, so that the trap runs during the wait.
  sleep $((CHECK_MINUTES * 60)) &
  wait $!
done
