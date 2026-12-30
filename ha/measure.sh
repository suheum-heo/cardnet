#!/bin/sh
set -eu
dir="${CARDNET_RESULTS:-results/ha6}"
n=$1
label=$2
mkdir -p "$dir"
leader=$(./ha/ctl exec -T pg1 patronictl -c /etc/cardnet.yml list -f json | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).find(x=>x.Role==='Leader').Member")
# Each invocation must contain exactly two samples for deltas.
: >"$dir/$label-io.jsonl"
profile(){
 ./ha/ctl exec -T "$leader" psql -U postgres -At -v ON_ERROR_STOP=1 <ha/profile.sql >>"$dir/$label-io.jsonl"
}
profile
status=0
HA_BENCH=1 node sustained.mjs 90 "$n" >"$dir/$label.jsonl" || status=$?
profile
tail -1 "$dir/$label.jsonl"
exit "$status"
