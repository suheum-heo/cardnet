# CardNet

[Interactive demo](https://suheum-heo.github.io/cardnet/) · [HA architecture](ha/README.md) · [Payment rules](domain.go) · [Ledger audit](audit.sql)

Trace a card payment from checkout to settlement. CardNet models merchants, acquirers, a payment network and issuers in Go. The React dashboard lets you authorize a purchase, inspect credit holds, post fees and reverse a settled transaction with a refund or chargeback.

![CardNet dashboard with live payment metrics, a four-stage authorization path and recent transactions](docs/overview.png)

## Try it in a minute

1. Open the [browser demo](https://suheum-heo.github.io/cardnet/) and pause generated traffic.
2. Choose **New transaction** and authorize $42.50. Capture, clear and settle the payment.
3. Look at the journal, issue a refund and check how the original entries are offset. Try a $5,001 authorization for a decline.

The browser edition compiles the Go payment rules to WebAssembly. Data stays in the tab and resets on reload. The infrastructure and performance tests run in the Docker edition only. All cards and authorizations are synthetic.

## Engineering highlights

- **Correctness.** PostgreSQL checks idempotency, credit availability and prior payment state inside the transaction that records each event. Accounting uses integer minor units.
- **Delivery.** A transactional outbox feeds Kafka. A durable consumer cursor and inbox suppress duplicate effects. Redis is optional for correctness.
- **Availability.** The [single-host HA lab](ha/README.md) adds three APIs, redundant proxies and workers, synchronous PostgreSQL replication, Patroni, etcd, WAL archiving and three Kafka brokers.
- **Verification.** The [fault runner](ha/soak.mjs) records per-client digests for independent replay. The [verifier](ha/verify.mjs) compares each PostgreSQL member, every Kafka event and the downstream projection.

## Performance and fault testing

The [latest trial](results/ha7/report.md) used 12 Node fetch clients, random UUIDv4 keys and three API replicas behind HAProxy. Each operation is one successful API call. The simulator generates synthetic payments. All timings are measurements from a single Docker Desktop host.

| Workload | Calls | Operations/s | p95 | p99 |
|---|---:|---:|---:|---:|
| 30 minutes with 11 outages | 875,180 | 486 | 12.10 ms | 28.52 ms |
| 90 seconds unpaced, isolated after maintenance | 220,168 | 2,446 | 9.01 ms | 14.92 ms |
| 90 seconds unpaced after recovery | 163,542 | 1,817 | 13.50 ms | 26.36 ms |

All 175,036 five-step payment lifecycles completed with 66 request retries and zero terminal errors. All three database copies matched the client records. [Kafka reconciliation](results/ha7/tests.txt) matched 2,056,396 distinct events across all workloads, including prior traffic. The consumer skipped 306 duplicate deliveries at that point. After the isolated benchmark, the [final audit](results/ha7/isolated/tests.txt) matched 1,092,339 payments and 2,709,896 distinct events with 711 duplicate deliveries skipped.

The longest gap between successes was **2.75 seconds**, down from 6.33 seconds in the [previous run](results/ha6/report.md). The three database rejoins took 27.23, 4.92 and 7.96 seconds. This trial used fresh volumes with less historical data. See [incident analysis](ha/availability.md) and [reproduction steps](ha/README.md#reproduce-the-compiled-trial).

The unpaced workload pairs authorization and reversal. The isolated measurement exceeded 2,400 ops/s after a serial vacuum and checkpoint with the separate development stack stopped. All HA replicas stayed online. The immediate post-fault measurement missed the 2,400 ops/s objective. See the [earlier comparison](results/ha6/report.md) for other clients and key formats.

## Run locally

Requires Node 22.18+, OpenSSL, Docker Compose and port 8080. Keep the generated local credentials together with your Docker volumes. Do not expose these development services to the internet.

```sh
./init-lab.sh
npm ci
npm run build
docker compose up -d
```

Open http://localhost:8080 after the first Go compilation and sample population. Run npm run build after UI edits, docker compose restart app after Go edits. Use docker compose stop and docker compose start to retain the single-node Kafka log and PostgreSQL cursor together. PostgreSQL data persists across container removal but this broker is ephemeral. For durable broker volumes use the HA deployment. Only the dashboard port is published on loopback. This development setup mounts source into the Go container.

## Explore

Pause generated traffic, choose New transaction and authorize a test purchase. Each manual card starts with $5,000 credit. Try $5,001 for a decline. Select any row to inspect fees and history or advance a payment.

- Authorized → Captured → Cleared → Settled. A reversal releases an authorization. Captured holds convert to receivables at clearing. Settled payments support a full refund or immediate successful chargeback, both reversing the entire journal including fees. No partial payments, repayment cycle, expiry or dispute adjudication.
- Merchant determines acquiring bank and MCC. Card determines issuer. These are in-process simulation rules. USD cents per major unit are USD 100, EUR 108, GBP 127 and CAD 74. Round half up. Interchange is 165 basis points (120 for grocery MCC 5411), plus 15 basis points for the network. Journal amounts are USD cents.
- On first start 180 purchases are seeded. A new simulated purchase runs every three seconds, stopping at a randomly selected stage. The generator has a high-limit card and uses oversized requests for declines. Pause resets on restart. The animated path illustrates routing, not packet timing.
- Dashboard polls every 1.5 seconds. All views use the newest 1,000 authorizations. Metrics cover the last 15 minutes within that window. Volume counts approved authorizations even if later reversed. Active holds covers authorized and captured payments in the window. Sparklines group by authorization time.

## API

```sh
curl -H 'Idempotency-Key: example-001' -H 'Content-Type: application/json' \
  -d '{"Action":"Authorize","Card":"4242","Amount":4250,"Currency":"EUR","Merchant":0}' \
  http://localhost:8080/api/payment
```

Amount is minor units. Merchant indexes the merchants array in GET /api/state. Use card 4242 or 8156. Send subsequent POSTs with a fresh key and {"ID":"<returned ID>","Action":"Capture"}. Other actions are Clear, Settle, Reverse, Refund and Chargeback. Replay the same key and payload for the original response. Changed payloads conflict. A new authorization key represents a new purchase. The UI attempts up to three times on network or server failures.

PostgreSQL takes a transaction advisory lock per write batch, including fallback writers. Transitions update the payment only if its status still matches the version used to compute the journal. Authorizations reserve available credit with a conditional update of the card exposure row. A reversal, refund or chargeback releases it in the same transaction as the payment state, journal and outbox event. The first upgraded start backfills exposure from existing payments. Stop older writers before upgrading. Redis caches responses for one minute. Cache failures trigger a three-second bypass. Database failures on new writes return HTTP 503. Retry with the same key to resolve ambiguous commits. PostgreSQL retains replay records. Kafka topic payments gets at-least-once snapshots keyed by event ID. The publisher sends up to 256 events together and removes only acknowledged IDs from the outbox. The status consumer deduplicates by event ID before updating downstream totals. The broker is ephemeral and the payment API runs independently of delivery. This single-instance development system has no authentication. Never enter real card data.

## Durable writes and delivery

The Go writer drains up to 64 already queued changes at once, without sleeping to accumulate a batch. One PostgreSQL statement applies the changes in order. The server returns HTTP success only after the statement commits. A business conflict affects just that request. A database failure aborts the batch and callers should retry with their original keys. Queue saturation and contention can still produce backpressure.

On upgrade, stop legacy writers and publishers before starting the new app. The embedded schema migrates unsent IDs into a narrow outbox table in the same transaction that retires the sent flag. The events table retains the full immutable response and request. Old versions that expect the sent column are incompatible with this migration.

The built-in Kafka reader consumes the single payments partition from the next offset stored in PostgreSQL. It validates each message body against its original event and rejects mismatched payloads and offset gaps. A single PostgreSQL transaction records unique event IDs in consumer_inbox, increments status_totals for newly inserted IDs and advances consumer_cursor. A failed transaction cannot partially apply these effects. Status amounts are cumulative gross USD cents per lifecycle event, so they must not be added across stages as payment revenue. Other consumers and external effects require their own deduplication.

```sh
docker compose exec -T db psql -U postgres -c 'table consumer_cursor' -c 'table status_totals'
docker compose exec -T db psql -U postgres < ha/effects.sql
```

Keep the Kafka partition and offset history together. A retention gap or mismatched event intentionally stalls delivery for investigation. A new single-node topic at offset zero must not be paired with a cursor from a removed broker. On disposable test stacks use a fresh project. Use a coordinated backup or a deliberate replay from the event log to rebuild production projections.

## Verification

```sh
npm test
node smoke.mjs
node benchmark.mjs --restart
docker compose exec -T db psql -U postgres < audit.sql
```

Smoke uses installed Chrome and creates a refunded payment. The benchmark needs $160 available on 4242. It writes synthetic records, reverses its load purchases and tests a chargeback. Omit --restart to skip restarting the app. The SQL audit compares net balances for every account against payment state.

## Sustained load and fault tests

Use Node 22.18+ and Docker Compose. Run from the project root. The lab uses port 18080, an independent Compose project, a separate database volume and shared Go build caches. The fault script stops lab services. Run only against a disposable lab. Set a fresh suffix for each clean comparison. The lab wrapper uses the same suffix for every command in this shell.

```sh
export LAB_SUFFIX=trial1
./run-load.sh 90
node faults.mjs
./lab exec -T db psql -v ON_ERROR_STOP=1 -U postgres < audit.sql
./lab exec -T -e VERIFY_LAB=yes app go test -count=1 -v .
./lab down
```

The runner pauses synthetic traffic and uses 12 closed-loop clients split evenly across both manual cards. Each cycle authorizes USD 1 and immediately reverses it with a different key. No retries are hidden. Duration is in seconds. Each 10-second line reports successful calls and latency in milliseconds, with a sampled pending event count. The final line includes full-run statistics and errors. Longer runs grow PostgreSQL, Kafka and Redis data. Compose down retains PostgreSQL but removes the ephemeral Kafka broker. Use a fresh suffix after teardown for broker verification.

The outage suite exercises simultaneous same-key requests without Redis, competing credit reservations, conflicting reversals, Kafka downtime during full refunds, an abrupt application stop with unpublished events, and a PostgreSQL outage. Recovery timing starts immediately before the Docker start command and polls at 150 ms intervals. The broker check reads the paused single-partition stream and compares every committed event ID and payload. Repeated deliveries are allowed. The SQL audit checks all journal balances and recomputes exposure from payment history.

For the replicated 30-minute test, follow the [HA runbook](ha/README.md). Use a separate project for each independent data set.

## Build the browser edition

With Go 1.25.14 and Node installed, run `npm ci`, then `./build-demo.sh`. Serve `site/` over HTTP. Only the compiled site is uploaded to Pages. No PostgreSQL credentials, payment database, server endpoints or fault controls are included.
