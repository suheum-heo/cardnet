#!/bin/sh
# Run with ha/trial. Keep the broker, database and client endpoint volumes.
set -eu
test "$CARDNET_HA_PROJECT" = cardnet-ha-trial
./ha/ctl run --rm --no-deps compiler
./ha/ctl up --no-build -d --no-deps --force-recreate worker worker2 app app2 app3
node ha/check.mjs
