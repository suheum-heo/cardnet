import { readFileSync } from "node:fs";
const rows = (file) =>
  readFileSync("results/" + file + ".jsonl", "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
const data = rows("ha6/soak"),
  end = data.at(-1);
const f = (n) => n.toFixed(2);
console.log(`# CardNet · Throughput and availability

All services ran on one Docker host. The unpaced test uses twelve clients by default, one authorization and one reversal per purchase. Each leg lasts 90 seconds. Capacity probes increase concurrency. The paced test uses twelve clients with one five-step payment every 120 ms per client. It includes retries in latency. It uses stable per-run keys, independent of the unpaced UUID experiments.

| Test | Clients | Calls/s | p95 ms | p99 ms | Errors |
|---|---:|---:|---:|---:|---:|`);
for (const [name, log] of [
  ["Prior unpaced, random", "ha5/after"],
  ["Baseline, random", "ha6/before"],
  ["Split queues, rejected", "ha6/lanes"],
  ["Pooled, random", "ha6/bench-12"],
  ["Pooled, random", "ha6/bench-48"],
  ["Tuned, random", "ha6/capacity"],
  ["Tuned, ordered", "ha6/ordered"],
  ["Tuned, ordered", "ha6/ordered12"],
  ["After soak, random", "ha6/after"],
  ["After soak, ordered", "ha6/after-ordered"],
  ["After soak, ordered", "ha6/after-capacity"],
  ["Follow-up, ordered · node:http", "ha6/native12"],
  ["Follow-up, ordered · fetch", "ha6/fetch12"],
  ["Previous paced", "ha5/soak"],
  ["Paced, 11 outages", "ha6/soak"],
]) {
  const a = rows(log),
    x = a.at(-1);
  console.log(
    "|",
    name,
    "|",
    x.clients ?? a[0].clients,
    "|",
    f(x.opsPerSec),
    "|",
    f(x.p95),
    "|",
    f(x.p99),
    "|",
    x.errors ?? x.terminal,
    "|",
  );
}
console.log(`
The follow-up trials used the same HTTP proxy, 12 closed-loop clients and UUIDv7 keys. Only the first follow-up used node:http. Both drivers parse each response and check payment states. A single pair cannot isolate host noise or warmup effects. These results are API operations per second. Each full authorization and reversal consumes two operations.

## WAL cost across concurrent runs

| Leg | WAL bytes/call | Full-page images per 1,000 calls | Backend buffers written | Checkpoints |
|---|---:|---:|---:|---:|`);
for (const file of ["capacity", "ordered", "after-capacity"]) {
  const [a, b] = rows("ha6/" + file + "-io");
  const n = rows("ha6/" + file).at(-1).operations;
  const diff = (k) => Number(b[k]) - Number(a[k]);
  console.log(
    "|",
    file,
    "|",
    f(diff("wal_bytes") / n),
    "|",
    f((1000 * diff("wal_fpi")) / n),
    "|",
    diff("backend_buffers"),
    "|",
    diff("checkpoints"),
    "|",
  );
}
console.log(`
Counters include concurrent publication, consumption, archiving and maintenance. Runs differ in cache state, checkpoint phase, retained history and host contention.

## Failure rehearsal

The client gap is the longest interval without any successful operation. The API now reports liveness independently of database readiness. An [isolated probe test](probe-test.txt) covers the previous routing failure. A separate shared-system pause remained during this run. See the [availability investigation](../../ha/availability.md).

Over ${end.seconds} seconds, ${end.operations} operations completed across ${end.completed} payments. There were ${end.retries} retries, ${end.terminal} terminal errors and ${end.failures} controller errors. The longest gap was ${end.maxGap} ms. The previous maximum was 8,468 ms.

| Fault | Stopped | Replacement | Observed ms | Client gap ms | Rejoin ms |
|---|---|---|---:|---:|---:|`);
for (const e of data.filter((x) => x.event === "degraded")) {
  const next = (kind) =>
    data.find(
      (x) => x.ms > e.ms && x.service === e.service && x.event === kind,
    );
  const up = next("restarted");
  console.log(
    "|",
    e.kind,
    "|",
    e.service,
    "|",
    e.elected?.next ??
      e.elected?.leader ??
      e.elected?.find?.((x) => x.Role === "Leader")?.Member ??
      "—",
    "|",
    e.observedMs,
    "|",
    up.client?.worstGap ?? "—",
    "|",
    ["postgres", "standby"].includes(e.kind) ? next("rejoined").rejoinMs : "—",
    "|",
  );
}
console.log(`
Observed times include controller and readiness polling. Gaps measure completed responses across all clients. Rejoin starts before Compose restart and ends when both replicas report streaming with zero lag in MB.

The rejoin objective is under 30 seconds. ${data.filter((x) => x.event === "rejoined" && x.rejoinMs >= 30000).length} of three rejoins missed it. The accounting tests and the rejoin deadline have separate outcomes.

## Ledger and delivery after all tests

| Member | Payments | Balance errors | Exposure errors | Pending | Events | Duplicates skipped | Projection errors |
|---|---:|---:|---:|---:|---:|---:|---:|`);
for (const x of rows("ha6/audit")) {
  const c = JSON.parse(readFileSync("results/ha6/consumer.json")).find(
    (y) => y.Member === x.Member,
  );
  console.log(
    "|",
    x.Member,
    "|",
    x.payments,
    "|",
    x.balances,
    "|",
    x.exposures,
    "|",
    x.pending,
    "|",
    c.events,
    "|",
    c.skipped,
    "|",
    c.mismatched,
    "|",
  );
}
console.log(
  "\n[Verification](tests.txt) · [Raw workload](soak.jsonl) · [Cluster](cluster.json) · [Archive](archive.json)",
);
