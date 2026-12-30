#!/bin/sh
set -eu
./lab up -d
i=0
until curl -fs http://127.0.0.1:18080/api/state >/dev/null; do
  i=$((i+1))
  [ "$i" -lt 90 ] || exit 1
  sleep 1
done
sleep 5
node sustained.mjs "${1:-90}"
