#!/bin/sh
set -eu
case "$PATRONI_NAME" in pg1|pg2|pg3) ;; *) exit 1 ;; esac
# No forking wrapper. Patroni is PID 1 and inherits the flock descriptor.
exec flock --no-fork "/fence/$PATRONI_NAME" patroni /etc/cardnet.yml
