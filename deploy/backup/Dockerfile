# The backup service: pg_dump, and rclone to copy dumps to object storage. Also
# restore.sh, run by hand (docs/DISASTER-RECOVERY.md), which reads rclone's JSON with jq.
FROM docker.io/library/postgres:18-alpine
RUN apk add --no-cache rclone jq
COPY backup.sh /usr/local/bin/backup.sh
COPY restore.sh /usr/local/bin/restore.sh
ENTRYPOINT ["/bin/sh", "/usr/local/bin/backup.sh"]
