#!/bin/sh
# The container starts as root, gives /data to PUID:PGID and then runs Aethertap as that user,
# so nobody has to create or chown the data folder first.
set -eu

# Started as another user already (compose user: or docker run --user): nothing to fix, just run.
if [ "$(id -u)" -ne 0 ]; then
    exec /usr/local/lib/aethertap "$@"
fi

PUID="${PUID:-1000}"
PGID="${PGID:-1000}"

for n in "$PUID" "$PGID"; do
    case "$n" in
        ''|*[!0-9]*) echo "PUID and PGID must be numbers" >&2; exit 1 ;;
    esac
done
if [ "$PUID" -eq 0 ] || [ "$PGID" -eq 0 ]; then
    echo "PUID and PGID must not be 0" >&2
    exit 1
fi

# Chown only when something in /data belongs to another user or group, so a correct start changes nothing.
if [ -n "$(find /data \( ! -uid "$PUID" -o ! -gid "$PGID" \) -print -quit)" ]; then
    chown -R "$PUID:$PGID" /data
fi

exec setpriv --reuid "$PUID" --regid "$PGID" --clear-groups /usr/local/lib/aethertap "$@"
