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
ORDERED_KEYS=1 HTTP_DRIVER=native ./ha/measure.sh 12 native12
ORDERED_KEYS=1 ./ha/measure.sh 12 fetch12
node ha/verify.mjs >"$dir/verify.log" || {
  if grep -q '^All accounting, delivery and handoff checks passed' "$dir/verify.log"; then
    node ha/results.mjs >"$dir/report.md"
  fi
  exit 1
}
node ha/results.mjs >"$dir/report.md"
