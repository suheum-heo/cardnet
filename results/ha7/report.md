# CardNet • 12-client trial

Single Docker Desktop VM, 10 CPUs, 8 GB. New database volumes with synthetic history accumulated across trials. Results are API operations per second. The two-call capacity workload differs from the paced five-call fault workload.

## Unpaced fetch · random UUIDv4 · 90 seconds

| Run | Ops/s | Errors | p95 ms | p99 ms | WAL bytes/op | WAL writes | Checkpoints |
|---|---:|---:|---:|---:|---:|---:|---:|
| [baseline](baseline.jsonl) | 2040.91 | 0 | 10.90 | 29.48 | 1857 | 54062 | 2 |
| [pooled](pooled.jsonl) | 1883.51 | 0 | 12.70 | 26.23 | 2081 | 45550 | 2 |
| [sync](sync.jsonl) | 2333.71 | 0 | 11.09 | 21.06 | 2261 | 61288 | 3 |
| [spread](spread.jsonl) | 1935.91 | 0 | 12.03 | 25.78 | 2126 | 50403 | 1 |
| [refill](refill.jsonl) | 1580.71 | 0 | 13.89 | 27.99 | 2533 | 28015 | 2 |
| [compact](compact.jsonl) | 1522.39 | 12 | 14.19 | 27.74 | — | — | — |
| [after](after.jsonl) | 1816.84 | 0 | 13.50 | 26.36 | 2614 | 46314 | 2 |
| [repeat](repeat.jsonl) | 1050.28 | 0 | 24.32 | 65.00 | 4187 | 24151 | 2 |
| [flush](flush.jsonl) | 1557.42 | 0 | 13.69 | 27.87 | 3704 | 39238 | 2 |
| [maintained](maintained.jsonl) | 2204.10 | 0 | 10.43 | 17.63 | 2786 | 55978 | 2 |
| [isolated](isolated.jsonl) | 2445.93 | 0 | 9.01 | 14.92 | 2727 | 63456 | 2 |

WAL counters cover the whole primary including concurrent consumer and outbox activity. The legs ran sequentially on growing data.

Baseline used the previous write path. Pooled added compiled services and replay cache changes. Sync added the batch lock, payment fillfactor and open_datasync with 30-second checkpoints. Spread extended checkpoints to 120 seconds. Refill tried a 500-microsecond collection delay with 45-second checkpoints. Compact removed that delay and reduced broker memory. HTTP 503s ended that leg without a closing I/O sample.

After was measured directly after the faults with 1 GiB per PostgreSQL container. Repeat ran hours later. Flush tried fdatasync with backend flush hints disabled and a 2 MiB checkpoint flush interval. Maintained used open_datasync, 512 KiB backend and checkpoint flush intervals, serial VACUUM ANALYZE and CHECKPOINT. Isolated restored the 256 KiB checkpoint flush interval and repeated maintenance with the independent port 8080 development stack stopped. Both used the original HA endpoint and all replicas. Only After determines the immediate post-fault throughput gate. The first audit below covers through After.

## Paced failure run

875180 calls across 175036 payments in 1800.097s at 486.18 ops/s. p95 12.096 ms and p99 28.524 ms. 66 retries, 0 terminal errors. Longest interval between successful responses across all clients was 2750 ms. This is distinct from individual request latency.

| Component | Service | Largest gap during handoff (ms) | Rejoin (ms) |
|---|---|---:|---:|
| broker | k3 | — | — |
| http | http2 | 418 | — |
| postgres | pg3 | 2091 | 27232 |
| api | app2 | — | — |
| redis | redis | — | — |
| db | db1 | 290 | — |
| standby | pg2 | — | 4924 |
| worker | worker2 | 145 | — |
| broker | k1 | — | — |
| postgres | pg1 | 2118 | 7963 |
| broker | k1 | — | — |

## Integrity after the capacity run

- pg1 checked 765589 payments and 2056396 events. Zero journal or exposure mismatches and zero pending messages. Skipped 306 duplicate deliveries.
- pg2 checked 765589 payments and 2056396 events. Zero journal or exposure mismatches and zero pending messages. Skipped 306 duplicate deliveries.
- pg3 checked 765589 payments and 2056396 events. Zero journal or exposure mismatches and zero pending messages. Skipped 306 duplicate deliveries.

[Fault timeline](soak.jsonl) · [Ledger](audit.jsonl) · [Projection](consumer.json) · [Go verification](tests.txt) · [VM pressure](pressure.jsonl)

After Maintained, all three copies matched on [982255 payments](final/audit.jsonl) and [2489728 distinct events](final/consumer.json). [Reconciliation tests](final/tests.txt) checked the same fault-run acknowledgments.

After Isolated, all three copies matched on [1092339 payments](isolated/audit.jsonl) and [2709896 distinct events](isolated/consumer.json). [Reconciliation tests](isolated/tests.txt) checked the same fault-run acknowledgments.
