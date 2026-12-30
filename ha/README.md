# CardNet high-availability lab

This separate Compose project runs on one Docker host. It has its own PostgreSQL, Kafka, Redis and build volumes. The app is exposed only at http://127.0.0.1:19080. The regular development stack on port 8080 can stay running. Use synthetic data only. The cluster uses plaintext traffic and lab credentials on its internal network.

The default Compose project is `cardnet-ha-wal`. The earlier `cardnet-ha` volumes are independent. Stop any application using port 19080 before starting this project. Keep the previous measurements in place for comparison. The original app and HA lab do not share payment data.

## Reproduce the compiled trial

The trial wrapper selects a separate project named `cardnet-ha-trial`, clears alternate client drivers and key formats, and uses the same port as the default project. Run only one HA project at a time. Use the prerequisites below. On a fresh checkout run `./init-lab.sh` and build the Patroni image first. Keep sufficient free space for all three database copies, the archive and Kafka.

```sh
export CARDNET_RESULTS=results/my-trial
./ha/trial ./ha/prepare.sh
./ha/trial ./ha/measure.sh 12 before
./ha/trial ./ha/run-trial.sh
./ha/trial node ha/trial-report.mjs before
```

Preparation builds Go once, provisions the topic, tunes the trial cluster and injects duplicate Kafka records for verification. Use `./ha/trial ./ha/install-trial.sh` after changing Go or embedded SQL. Stop this stack with `./ha/trial ./ha/ctl stop`. Keep generated traffic off during measurement. The runner refuses to overwrite a fault timeline. It records pressure counters from the Linux VM, runs the same 11 outages, repeats the original 90-second fetch workload and audits all nodes. The report exits nonzero for throughput at or below 2,400, a gap of at least 6,334 ms or any rejoin at or above 30 seconds. Check the integrity results separately.

The overlay caps each PostgreSQL container at 1 GiB and bounds each broker at 640 MiB with a 256 MiB maximum Java heap. A Go metadata probe checks partition leadership, ISR membership and minimum ISR without launching Java for each poll. PostgreSQL uses open_datasync on Linux with synchronous commit and a 45-second checkpoint interval. New payments tables reserve 20% of each page for updates. On an existing trial the equivalent table change is `ALTER TABLE payments SET (fillfactor=80)`, which only affects future page allocation.

### Isolated capacity check

For a separate 90-second check, leave the independent development stack on port 8080 stopped. The recorded run kept all HA components on port 19080, including Kafka and synchronous replication. Use an idle compiled trial with generated traffic paused, after the audit has finished.

```sh
CARDNET_RESULTS=results/my-capacity ./ha/trial ./ha/isolated.sh
```

This runs serial VACUUM ANALYZE on the hot tables, requests a checkpoint, waits 12 seconds and runs the unchanged benchmark. Setup time is excluded. The isolated script has its own throughput assertion. It does not override the immediate post-fault result. Keep the two numbers separate. The [raw series](../results/ha7/isolated.jsonl) records 10-second windows and the aggregate. To reconcile after extra benchmarks, copy the original soak.jsonl into a fresh results directory under the repo and run `CARDNET_RESULTS=results/my-recheck ./ha/trial node ha/verify.mjs` with that directory selected.

## Run from the repository root

Use Docker Compose, Node 22.18+ and an available port 19080. The initial build needs internet access for images, Python packages and Go modules. The test machine had 10 Docker CPUs and 8 GB Docker RAM. Leave several GB for WAL, replicated event data and broker logs.

```sh
./init-lab.sh  # only on a fresh checkout
docker build -t cardnet-patroni:wal16 ha
./ha/ctl up -d
./ha/ctl ps
./ha/ctl logs --tail 20 app
```

Wait until the app is serving /api/state and the payments topic has three in-sync replicas. The initial Go build may take several minutes. The app seeds synthetic records once and starts with generated traffic disabled. Kafka auto-creation uses the cluster defaults of one partition, replication factor three and minimum in-sync replicas two. The recorded run created the topic explicitly during startup. To provision it manually on a fresh lab, start guard, db, k1, k2, k3 and redis first, then use the following commands.

```sh
./ha/ctl exec -T k1 /opt/kafka/bin/kafka-topics.sh --bootstrap-server k1:9092 --create --if-not-exists --topic payments --partitions 1 --replication-factor 3 --config min.insync.replicas=2
./ha/ctl up -d
```

Inspect leadership and replica status with these commands. Use a surviving member if the listed one is down.

```sh
./ha/ctl exec -T pg1 patronictl -c /etc/cardnet.yml list
./ha/ctl exec -T k1 /opt/kafka/bin/kafka-topics.sh --bootstrap-server k1:9092 --describe --topic payments
```

## Application replicas

The two HTTP HAProxy processes (http1 and http2) share the network namespace of lb. Two PostgreSQL proxies (db1 and db2) share the namespace of db. These namespace holders keep addresses stable and perform no traffic forwarding. Each HAProxy pair uses its own exclusive flock in the proxylocks volume. The standby blocks until the current owner exits. No external controller or Docker socket is needed. The host port remains 19080. The HTTP proxy distributes requests across app, app2 and app3. X-CardNet-Replica identifies the backend. Readiness checks require a writable database with the batch function installed.

Worker and worker2 use the same election mechanism with a separate volume. Only the owner initializes schema, runs simulated traffic, publishes the outbox, consumes Kafka and listens on the private batch socket. The simulation switch is persisted. NO_TRAFFIC only supplies its initial value. On takeover the new worker resumes at the committed cursor. A crash after publication can cause redelivery. The transactional inbox deduplicates these events.

The shared writer combines concurrent requests from all three APIs into a single batch. The PostgreSQL procedure takes one transaction advisory lock for the batch, including when API instances fall back to local writes, and checks request keys and prior state. When the socket cannot be opened, API instances use their own database batches. An interrupted call returns a retryable error. A bounded snapshot cache avoids a read on immediate capture or reversal. A conditional SQL update still requires Authorized. Redis receives best-effort cache writes after commit. A missing hint or cache entry always goes through PostgreSQL.

Run `node ha/check.mjs` to see active owners. Owner files are diagnostic and may be stale during transitions. The fault runner stops the active process container, requires a new owner and successful requests while the old one is down, and confirms the worker cursor advances. The proxy and worker tests cover stopped processes. A hung process can hold a lock indefinitely. Losing a namespace holder, shared volume or Docker host can still interrupt service. Keep both namespace holders running and recreate their dependent proxies if the holders are replaced.

Existing clusters need this dynamic configuration change to match bootstrap. Verify settings on each server after reload. More frequent checkpoints limit rewind distance and can add write overhead. The smaller local WAL floor increases reliance on the archive for extended outages.

```sh
./ha/ctl exec -T pg1 patronictl -c /etc/cardnet.yml edit-config cardnet --pg checkpoint_timeout=45s --pg checkpoint_completion_target=0.55 --pg autovacuum_naptime=10s --pg backend_flush_after=512kB --pg wal_keep_size=256MB --pg max_wal_size=1GB --force
```

## Health checks and performance

The HTTP proxy checks /livez, which tests the API process independently of shared storage. /ready still checks the writer role and schema. PostgreSQL routing checks Patroni /primary every 300 ms and requires three failures, with up to 3.2 seconds for a stalled response. A negative response or refused connection counts immediately. A slow role endpoint can leave a stale route temporarily. PostgreSQL and Patroni still enforce writability. This change cannot compensate for a frozen host or database.

Run `python3 ha/probe-test.py` after building the lab image. The test uses a separate Docker network namespace without external networking. It delays role checks for 8.47 seconds, makes shared readiness unavailable, keeps backends functional, then changes the primary and verifies routing. No database or real cluster member is paused.

The browser uses ordered UUIDv7 request keys. The default benchmark retains UUIDv4 for historical comparison. The ordered variant keeps its timestamp prefix across retries. Both variants use the same durable token checks, SQL constraints and synchronous commit policy. The writer pools up to 64 requests rather than splitting batches by card. Autovacuum checks more often to reclaim short-lived outbox rows.

## Reproduce the 12-client throughput test

Run these commands separately on an idle lab. Each generates new payments. The first uses the Node HTTP driver with connection reuse. The second uses fetch. Both validate the response status for each payment before issuing the reversal. These trials are separate from the 30-minute failure workload.

```sh
HTTP_DRIVER=native ORDERED_KEYS=1 ./ha/measure.sh 12 local-native
ORDERED_KEYS=1 ./ha/measure.sh 12 local-fetch
```

## Repeat the benchmark

The commands below deliberately stop individual lab containers for approximately 45 seconds. Preserve results/ha6 before starting. Run with generated traffic paused and no other workload. On a fresh cluster run the replay test once after seeding and consumer catch-up. The delivery audit expects at least 128 duplicate deliveries. The test card needs $3,000 of available credit.

```sh
python3 -B -m unittest discover -s ha
node ha/check.mjs
./ha/ctl exec -T -e REPLAY_LAB=yes app go test -count=1 -run 'TestDuplicateDelivery|TestConcurrentPayments' -v .
./ha/run.sh
```

The script runs the 30-minute fault schedule, five 90-second benchmarks including two client-driver trials and full verification. It reads historical reference files from results/ha5 and the pre-run files under results/ha6. The earlier experiments use different builds. Leave their inputs in place. To measure a separate capacity point, run `ORDERED_KEYS=1 ./ha/measure.sh 64 mylabel` using a new label. Measurements include asynchronous worker I/O. Reserve disk space for all three database copies and the WAL archive.

Rejoin time starts immediately before the Compose start command. It ends at the first healthy Patroni poll showing a running leader, two streaming members with zero reported lag in MB and a synchronous standby. This includes startup and polling delays. The check uses Patroni’s rounded lag metric. Each database rejoin must take under 30 seconds. The API outage check requires both surviving instances to complete payments during the outage and all three to serve traffic again afterward.

Use `./ha/ctl stop` to stop the lab and `./ha/ctl start` to resume all services. Wait for quorum and the primary route to become available. If a test is interrupted while a service is down, run `./ha/ctl start` and inspect both clusters before another run. Retain all persistent volumes as a set. Kafka retention must cover the entire outbox history for the delivery audit.

## I/O profiling and migration

Run `./ha/profile.sh mylabel` from the root to produce 90 seconds of unpaced payments and reversals, periodic PostgreSQL I/O snapshots, wait samples and settings under results/ha3. The script forces a checkpoint before measurement and another around 40 seconds into the test. It must run without a concurrent fault controller. The snapshots contain cumulative primary counters. Subtract the initial reading, normalize by completed calls, and use only intervals on the same running primary. The sampler used during the soak records counters separately for each server. Server restarts reset some statistics. Sampling errors from stopped members during outages are expected. A PostgreSQL checkpoint's write phase includes intentional pacing, so the reported write duration is not device busy time.

An earlier profiling experiment used the earlier implementation with tracking enabled on a database containing 260,664 payments. The tuned run switched to grouped writes, a compact outbox, a durable Kafka projection, LZ4 WAL compression, a 3 GB maximum WAL target and a more active background writer. The final configuration also increased shared_buffers from 128 to 256 MB and wal_buffers from 4 to 16 MB. An offline reindex of the existing events_token_key reduced its size from 210 to 91 MB. The table had grown from repeated flag updates. Do not run an offline reindex against live traffic. The measurements include the combined effects of these changes, cache state and increasing history.

New clusters read bootstrap settings from the generated patroni.yml. Existing HA deployments use the dynamic settings in etcd. Stop old app writers before upgrading schema. Apply the reviewed values with patronictl edit-config, restart PostgreSQL members as required for shared memory changes and inspect every member before starting the app. Keep synchronous_commit, fsync and full_page_writes enabled. These settings were sized for this machine. Account for memory on all three nodes.

## Design and failure boundaries

- Each PostgreSQL 16 instance runs Patroni. Three etcd members provide the leader lease. HAProxy forwards connections only to the node whose Patroni /primary endpoint is healthy. It closes old sessions on demotion. Strict synchronous replication requires one standby flush in addition to the primary. Patroni can assign another synchronous standby and promote an eligible synchronous member. The former primary can rejoin using pg_rewind. The soak runner only stops and restarts containers. It never invokes promotion or leader selection.
- Three KRaft brokers also serve as controllers. Writes require acknowledgements from all in-sync replicas and at least two in sync. The publisher bootstraps through all three. A transaction can commit while Kafka is unavailable. Pending events remain in PostgreSQL for at-least-once publication. Each event ID is a deduplication key.
- These mechanisms protect against the single process outages exercised here. They provide no independent host or disk failure domains. A worker handoff can delay event delivery while API writes accumulate in the outbox. Host power loss, network partitions, complete backup restoration and simultaneous quorum loss remain untested. Without an eligible synchronous standby, writes can block. A client must retry ambiguous results using the original idempotency key. The load generator allows a longer retry budget than the interactive UI.
- The 90-second benchmark is closed-loop and unpaced, with 12 clients by default and two calls per payment. The 30-minute soak paces 12 workers to one cycle per worker every 120 ms, at most 100 cycles or 500 API operations per second. Each payment is authorized, captured, cleared, settled and refunded or charged back. Clients wait for a response before moving forward. Throughput falls during an outage and does not model an unbounded queue of arriving requests. Latencies include retry delays, with separate longest gaps and outage observations. The ten-second queue samples can miss peaks.
- The verifier waits for replication and outbox drain, checks all three SQL copies, and matches per-client digests of request key, transaction ID and status against each copy. It checks every journal stage, fees, FX and final state. The Kafka test reads the whole single-partition topic, compares payload hashes to PostgreSQL and reports duplicate deliveries separately. It runs against a quiescent cluster.

The additional rejoin probe stops the current primary for 45 seconds, requests a checkpoint on the promoted primary, verifies that all replicas return and reverses its test payment. Failures of the recovery deadline are retained in the soak log. The verifier returns nonzero in that case, even if all individual payment and ledger checks pass. The original incident notes document the assisted rebuild and separate continuation of the outage schedule.

## Fast failover on one Docker host

Patroni 4.0.6 clamps the leader TTL to at least 20 seconds. A separate guard watches the cluster over the private etcd API. The guard has no Docker socket and takes no instructions from the test harness.

1. Each node's entrypoint executes Patroni as PID 1 while holding an exclusive local filesystem lock on its own file under /fence. Startup waits for that lock. All three containers and the guard must mount the same local volume, with the original files intact.
2. The guard checks the leader identity, lease and synchronous standby record in etcd. A live, paused or disconnected process retains its lock. Network errors and missing evidence leave failover to Patroni.
3. After obtaining the former primary's lock, the guard checks that the synchronous candidate is running, belongs to this PostgreSQL cluster and has replay enabled. It holds the lock through an atomic etcd transaction that checks the revisions of the cluster identity, leader, membership and synchronous configuration before removing the stale leader and member records. Patroni conducts the election.
4. The load test records the longest gap between any completed API operations while each primary is down. The verifier requires both gaps under 10 seconds and successful operations before the stopped member restarts. The separate observed election measurement includes polling and the assignment of a replacement synchronous standby.

This mechanism relies on one kernel, shared file locks, one PID namespace per container, fixed node identities, trusted local containers and the pinned Patroni etcd schema. Never delete or replace lock files or start PostgreSQL outside the container entrypoint. Do not use this guard across machines, network filesystems or mixed deployments. Without the guard, the ordinary 20-second lease mechanism remains in force. A ten-second bound does not apply to network partitions or quorum loss.

## WAL archive and automatic rejoin

Each primary publishes finished WAL segments, history and backup markers to a private Docker volume. The archive script flushes a temporary file, links it into place atomically and syncs the directory. Repeated identical writes succeed. A different file at the same name fails closed. PostgreSQL archives on segment completion with a 60-second archive timeout during activity. Synchronous replication protects acknowledged transactions between archive switches.

A returning node uses pg_rewind, archive replay and streaming replication. Patroni is configured to replace a diverged local copy from the leader if rewind fails or recovery from the divergent timeline is impossible. That fallback may discard the node's divergent local data. It is appropriate for this replicated synthetic lab. The archive and rewind path is verified separately from the fallback. There is no unconditional rebuild based on elapsed time or a transient health-check failure.

The preflight stops the asynchronous replica, creates a restore point on a new segment, checks that it is archived, and requires the returning replica to log retrieval of that exact segment and reach the marked LSN. The final verification forces another segment switch and compares the published bytes with the original. To check capacity and recent archiver errors, use these commands on the active leader.

```sh
./ha/ctl exec -T pg1 du -sh /archive
./ha/ctl exec -T pg1 psql -U postgres -c "select archived_count,failed_count,last_failed_wal,last_archived_time from pg_stat_archiver"
```

The 256 MB wal_keep_size is a minimum for the local WAL directory. The separate archive has no automatic expiry. Monitor space before repeated tests and keep the volume with the associated cluster. Archiving onto the same host does not protect against losing that host. A recovery plan for a production deployment also needs independent base backups, off-host storage, a retention policy tied to backup coverage and restore drills.
