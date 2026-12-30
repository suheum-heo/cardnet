#!/bin/sh
set -eu
label=$1
host=$(./ha/ctl exec -T pg1 patronictl -c /etc/cardnet.yml list -f json | node -e "console.log(JSON.parse(require('fs').readFileSync(0)).find(x=>x.Role==='Leader').Member)")
sql(){ ./ha/ctl exec -T "$host" psql -XqAt -v ON_ERROR_STOP=1 -U postgres "$@"; }
dir=results/ha3
sql -c "select current_setting('track_wal_io_timing'),current_setting('track_io_timing'),current_setting('synchronous_commit'),current_setting('wal_compression'),current_setting('checkpoint_timeout'),current_setting('max_wal_size'),(select count(*) from payments)" > "$dir/$label-settings.txt"
sql -c 'checkpoint'
sleep 2
sql < ha/profile.sql > "$dir/$label-io.jsonl"
(sql <<'SQL'
select coalesce(wait_event,'CPU'),count(*) from pg_stat_activity where backend_type='client backend' and state='active' and pid<>pg_backend_pid() group by 1
\watch interval=0.1 count=900
SQL
) >"$dir/$label-waits.txt" &
sampler=$!
HA_BENCH=1 node sustained.mjs 90 > "$dir/$label.jsonl" &
load=$!
for i in 1 2 3 4 5 6 7 8 9; do
 sleep 9.7
 sql < ha/profile.sql >> "$dir/$label-io.jsonl"
 if [ "$i" = 4 ]; then sql -c 'checkpoint' & fi
done
wait "$load"
wait "$sampler"
sleep 1
sql < ha/profile.sql >> "$dir/$label-io.jsonl"
tail -1 "$dir/$label.jsonl"
