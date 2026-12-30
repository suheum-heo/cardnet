#!/bin/sh
# Capacity check for an idle, compiled HA lab. Leave other projects alone.
set -eu
test "$CARDNET_HA_PROJECT" = cardnet-ha-trial
test "$CARDNET_COMPILED" = 1
dir=$CARDNET_RESULTS
test ! -e "$dir/isolated.jsonl" || { echo "Choose a fresh CARDNET_RESULTS directory" >&2; exit 1; }
if curl --max-time 2 -fsS http://127.0.0.1:8080/livez >/dev/null 2>&1; then
  echo "Port 8080 is active. Use an idle host to reproduce the isolated measurement." >&2
  exit 1
fi
leader=$(node ha/check.mjs | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).postgres.find(x=>x.Role==='Leader').Member")
case "$leader" in pg1|pg2|pg3) ;; *) exit 1 ;; esac
./ha/ctl exec -T "$leader" psql -U postgres -v ON_ERROR_STOP=1 \
  -c 'VACUUM (ANALYZE, PARALLEL 0) payments,events,outbox,consumer_inbox' -c 'CHECKPOINT'
sleep 12
./ha/measure.sh 12 isolated
node --input-type=module - "$dir/isolated.jsonl" <<'JS'
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const s = JSON.parse(readFileSync(process.argv[2], "utf8").trim().split("\n").at(-1));
assert(s.driver === "fetch" && s.keys === "v4" && s.clients === 12);
assert(s.seconds >= 90 && s.errors === 0 && s.operations === 2 * s.cycles);
assert(Object.keys(s.replicas).length === 3 && Object.values(s.replicas).every(n => n > 0));
assert(s.opsPerSec > 2400, "isolated capacity target missed");
JS
