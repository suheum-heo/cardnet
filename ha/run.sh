#!/bin/sh
set -eu
dir=results/ha6
mkdir -p "$dir"
node ha/check.mjs
node ha/replicas.mjs >"$dir/replay.txt"
node ha/soak.mjs >"$dir/soak.jsonl"
./ha/measure.sh 12 after
ORDERED_KEYS=1 ./ha/measure.sh 12 after-ordered
ORDERED_KEYS=1 ./ha/measure.sh 64 after-capacity
node ha/verify.mjs >"$dir/verify.log"
node ha/results.mjs >"$dir/report.md"
