#!/bin/sh
set -eu
test "$CARDNET_HA_PROJECT" = cardnet-ha-trial
./ha/ctl run --rm --no-deps compiler
./ha/ctl up --no-build -d guard k1 k2 k3 redis > /dev/null
for i in $(seq 1 24); do
 if ./ha/ctl run --rm -T --no-deps --entrypoint /opt/kafka/bin/kafka-topics.sh k1 --bootstrap-server k1:9092 --create --if-not-exists --topic payments --partitions 1 --replication-factor 3 --config min.insync.replicas=2; then break; fi
 test "$i" -lt 24 || exit 1
 sleep 2
done
./ha/ctl up --no-build -d
node ha/check.mjs
./ha/ctl exec -T pg1 patronictl -c /etc/cardnet.yml edit-config cardnet \
 --pg checkpoint_timeout=45s --pg checkpoint_completion_target=0.65 \
 --pg wal_sync_method=open_datasync --force
sleep 5
./ha/ctl exec -T -e REPLAY_LAB=yes app go test -count=1 -run 'TestDuplicateDelivery|TestConcurrentPayments' -v .
