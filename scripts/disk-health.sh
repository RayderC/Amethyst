#!/bin/sh
# Writes every disk's SMART report as one JSON file for Amethyst's "Server health" card, which reads it from
# its data folder. Run as root (smartctl needs it), hourly from cron:
#   /etc/cron.d/amethyst-disk-health:  17 * * * * root /usr/local/sbin/amethyst-disk-health.sh /path/to/amethyst/data
# Sleeping disks are not woken (-n standby); they show as "asleep" until a check finds them awake.
set -u
DATA="${1:?usage: amethyst-disk-health.sh <amethyst data folder>}"
OUT="$DATA/host-health"
SMARTCTL=/usr/sbin/smartctl
mkdir -p "$OUT"
TMP="$(mktemp "$OUT/.disk-health.XXXXXX")"
{
  printf '{"time":%s,"disks":[' "$(date +%s)"
  first=1
  for d in $(lsblk -dn -o NAME,TYPE | awk '$2=="disk"{print $1}'); do
    [ "$first" = 1 ] || printf ','
    first=0
    # smartctl's exit code is a bit mask of findings; the JSON is printed either way.
    "$SMARTCTL" -j -a -n standby "/dev/$d" 2>/dev/null || true
  done
  printf ']}'
} > "$TMP"
chmod 644 "$TMP"
mv -f "$TMP" "$OUT/disk-health.json"
