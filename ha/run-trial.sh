#!/bin/sh
set -eu
test "$CARDNET_HA_PROJECT" = cardnet-ha-trial
dir=$CARDNET_RESULTS
test ! -e "$dir/soak.jsonl" || { echo "Set CARDNET_RESULTS to a new directory" >&2; exit 1; }
mkdir -p "$dir"
node ha/check.mjs
node ha/replicas.mjs >"$dir/replicas.txt"
./ha/ctl exec -T guard python3 - <ha/pressure.py >"$dir/pressure.jsonl" &
sample=$!
node ha/soak.mjs >"$dir/soak.jsonl"
wait "$sample"
benchmark=0
./ha/measure.sh 12 after || benchmark=$?
node ha/verify.mjs >"$dir/verify.log"
test "$benchmark" = 0 || exit "$benchmark"
node ha/trial-report.mjs >"$dir/report.md"
