# The monitor service: shell checks of the machine and the app, alerts through ntfy.
FROM docker.io/library/alpine:3
RUN apk add --no-cache curl
COPY monitor.sh /usr/local/bin/monitor.sh
ENTRYPOINT ["/bin/sh", "/usr/local/bin/monitor.sh"]
