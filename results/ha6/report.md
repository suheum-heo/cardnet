# CardNet · Throughput and availability

All services ran on one Docker host. The unpaced test uses twelve clients by default, one authorization and one reversal per purchase. Each leg lasts 90 seconds. Capacity probes increase concurrency. The paced test uses twelve clients with one five-step payment every 120 ms per client. It includes retries in latency. It uses stable per-run keys, independent of the unpaced UUID experiments.

| Test | Clients | Calls/s | p95 ms | p99 ms | Errors |
|---|---:|---:|---:|---:|---:|
| Prior unpaced, random | 12 | 1293.31 | 19.51 | 44.94 | 0 |
| Baseline, random | 12 | 1384.15 | 20.78 | 53.63 | 0 |
| Split queues, rejected | 12 | 579.39 | 50.57 | 94.62 | 0 |
| Pooled, random | 12 | 988.94 | 30.77 | 55.53 | 0 |
| Pooled, random | 48 | 2045.14 | 53.94 | 111.89 | 0 |
| Tuned, random | 64 | 1676.47 | 87.78 | 169.89 | 0 |
| Tuned, ordered | 64 | 3310.59 | 50.53 | 121.76 | 0 |
| Tuned, ordered | 12 | 1643.21 | 16.49 | 35.60 | 0 |
| After soak, random | 12 | 1631.85 | 15.74 | 33.98 | 0 |
| After soak, ordered | 12 | 2190.17 | 11.60 | 21.83 | 0 |
| After soak, ordered | 64 | 3567.39 | 36.65 | 81.05 | 0 |
| Follow-up, ordered · node:http | 12 | 2729.36 | 8.96 | 19.08 | 0 |
| Follow-up, ordered · fetch | 12 | 1953.61 | 13.06 | 27.00 | 0 |
| Previous paced | 12 | 483.72 | 14.64 | 32.77 | 0 |
| Paced, 11 outages | 12 | 474.26 | 23.47 | 53.50 | 0 |

The follow-up trials used the same HTTP proxy, 12 closed-loop clients and UUIDv7 keys. Only the first follow-up used node:http. Both drivers parse each response and check payment states. A single pair cannot isolate host noise or warmup effects. These results are API operations per second. Each full authorization and reversal consumes two operations.

## WAL cost across concurrent runs

| Leg | WAL bytes/call | Full-page images per 1,000 calls | Backend buffers written | Checkpoints |
|---|---:|---:|---:|---:|
| capacity | 5412.67 | 1476.29 | 20036 | 1 |
| ordered | 1912.49 | 39.92 | 55574 | 1 |
| after-capacity | 1940.85 | 44.25 | 59997 | 2 |

Counters include concurrent publication, consumption, archiving and maintenance. Runs differ in cache state, checkpoint phase, retained history and host contention.

## Failure rehearsal

The client gap is the longest interval without any successful operation. The API now reports liveness independently of database readiness. An [isolated probe test](probe-test.txt) covers the previous routing failure. A separate shared-system pause remained during this run. See the [availability investigation](../../ha/availability.md).

Over 1800.079 seconds, 853700 operations completed across 170740 payments. There were 123 retries, 0 terminal errors and 0 controller errors. The longest gap was 6334 ms. The previous maximum was 8,468 ms.

| Fault | Stopped | Replacement | Observed ms | Client gap ms | Rejoin ms |
|---|---|---|---:|---:|---:|
| broker | k1 | k2 | 9070 | — | — |
| http | http2 | http1 | 1258 | 807 | — |
| postgres | pg3 | pg2 | 6474 | 2252 | 46239 |
| api | app2 | — | 444 | — | — |
| redis | redis | — | 391 | — | — |
| db | db2 | db1 | 493 | 364 | — |
| standby | pg1 | pg2 | 3561 | — | 7782 |
| worker | worker | worker2 | 1768 | 416 | — |
| broker | k1 | k2 | 10560 | — | — |
| postgres | pg2 | pg3 | 6087 | 2476 | 28945 |
| broker | k1 | k2 | 11030 | — | — |

Observed times include controller and readiness polling. Gaps measure completed responses across all clients. Rejoin starts before Compose restart and ends when both replicas report streaming with zero lag in MB.

The rejoin objective is under 30 seconds. 1 of three rejoins missed it. The accounting tests and the rejoin deadline have separate outcomes.

## Ledger and delivery after all tests

| Member | Payments | Balance errors | Exposure errors | Pending | Events | Duplicates skipped | Projection errors |
|---|---:|---:|---:|---:|---:|---:|---:|
| pg1 | 3042526 | 0 | 0 | 0 | 8694804 | 1388 | 0 |
| pg2 | 3042526 | 0 | 0 | 0 | 8694804 | 1388 | 0 |
| pg3 | 3042526 | 0 | 0 | 0 | 8694804 | 1388 | 0 |

[Verification](tests.txt) · [Raw workload](soak.jsonl) · [Cluster](cluster.json) · [Archive](archive.json)
