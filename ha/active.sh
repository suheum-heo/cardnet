#!/bin/sh
# This lab uses one Docker kernel. Only the lock holder starts the service.
set -eu
role=$1
shift
mkdir -p /run/cardnet
exec 9>"/run/cardnet/$role.lock"
flock 9
echo "$INSTANCE" >"/run/cardnet/$role.owner"
echo "active $role on $INSTANCE"
# Keep the supervisor alive because HAProxy can close inherited descriptors.
"$@" &
child=$!
trap 'kill -TERM "$child" 2>/dev/null || true; wait "$child" || true; exit 0' TERM INT
wait "$child"
