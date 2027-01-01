#!/bin/sh
# Writes how full each disk is, whether the backup stick is plugged in, and how the backups went, as one JSON file
# for Amethyst's "Server health" card. Only reads. Run as root every 5 minutes from cron:
#   */5 * * * * root /usr/local/sbin/amethyst-server-status.sh <amethyst data folder> <where the stick is mounted> "Name|systemd service|file touched after a good backup" ...
# Use "" for the stick if there isn't one. Backups are optional.
set -u
DATA="${1:?usage: amethyst-server-status.sh <amethyst data folder> [stick mount] [backup ...]}"
STICK="${2:-}"
shift; [ $# -gt 0 ] && shift
OUT="$DATA/host-health"
str() { printf '%s' "$1" | tr '\000-\037' ' ' | cut -c1-300 | sed 's/\\/\\\\/g; s/"/\\"/g'; }
mkdir -p "$OUT"
TMP="$(mktemp "$OUT/.server-status.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
{
  printf '{"time":%s,"volumes":[' "$(date +%s)"
  first=1
  timeout 30 df -B1 --output=source,size,avail,pcent,target -x tmpfs -x devtmpfs -x overlay -x efivarfs -x squashfs 2>/dev/null | tail -n +2 |
  while read -r src size avail pct target; do
    case "$target" in /boot*) continue;; esac
    [ "$first" = 1 ] || printf ','
    first=0
    printf '{"source":"%s","size":%s,"free":%s,"percent":%s,"mount":"%s"}' "$(str "$src")" "$size" "$avail" "$(printf '%s' "$pct" | tr -dc 0-9)" "$(str "$target")"
  done
  printf '],"stick":'
  if [ -z "$STICK" ]; then printf 'null'
  else
    # Still listed as mounted after being pulled out? Then its device is gone.
    dev="$(findmnt -rn -o SOURCE --mountpoint "$STICK" 2>/dev/null | tail -1)"
    in=false; [ -n "$dev" ] && [ -b "$dev" ] && in=true
    printf '{"mount":"%s","in":%s}' "$(str "$STICK")" "$in"
  fi
  printf ',"backups":['
  first=1
  for b in "$@"; do
    name="${b%%|*}"; rest="${b#*|}"; unit="${rest%%|*}"; stamp="${rest#*|}"
    get() { systemctl show "$unit.service" -p "$1" --value 2>/dev/null; }
    ended="$(get ExecMainExitTimestamp)"; [ -n "$ended" ] && ended="$(date -d "$ended" +%s 2>/dev/null)"
    failed=false; why=""
    case "$(get ActiveState)" in
      activating|active) ;;
      *) if [ "$(get Result)" != success ]; then
           failed=true
           why="$(journalctl -u "$unit.service" -n 40 -o cat 2>/dev/null | grep FAILED | tail -1 | sed 's/.*FAILED:* *//')"
         fi;;
    esac
    good="$(stat -c %Y "$stamp" 2>/dev/null)"
    [ "$first" = 1 ] || printf ','
    first=0
    printf '{"name":"%s","good":%s,"ended":%s,"failed":%s,"why":"%s"}' "$(str "$name")" "${good:-null}" "${ended:-null}" "$failed" "$(str "$why")"
  done
  printf ']}'
} > "$TMP"
chmod 644 "$TMP"
mv -f "$TMP" "$OUT/server-status.json"
