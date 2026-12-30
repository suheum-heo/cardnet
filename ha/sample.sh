#!/bin/sh
# Read-only snapshots. Treat restarts as counter resets, never as negative I/O.
set -eu
dir=results/ha3
while ! grep -q '"event":"summary"' "$dir/soak.jsonl"; do
 for host in pg1 pg2 pg3; do
  ./ha/ctl exec -T "$host" psql -XAtq -v ON_ERROR_STOP=1 -U postgres <ha/profile.sql >> "$dir/soak-$host.jsonl" || true
 done
 sleep 55
done
