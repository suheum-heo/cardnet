import { existsSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const dir = process.env.CARDNET_RESULTS || "results/ha7";
const rows = (file) =>
  readFileSync(dir + "/" + file, "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse);
const log = rows("soak.jsonl");
const summary = log.at(-1);
const joins = log.filter((x) => x.event === "rejoined");
const audit = rows("audit.jsonl");
const consumers = JSON.parse(readFileSync(dir + "/consumer.json"));
const out = console.log;
assert(summary.event === "summary" && summary.seconds >= 1800);
out("# CardNet • 12-client trial\n");
out(
  "Single Docker Desktop VM, 10 CPUs, 8 GB. New database volumes with synthetic history accumulated across trials. Results are API operations per second. The two-call capacity workload differs from the paced five-call fault workload.\n",
);
out("## Unpaced fetch · random UUIDv4 · 90 seconds\n");
out(
  "| Run | Ops/s | Errors | p95 ms | p99 ms | WAL bytes/op | WAL writes | Checkpoints |",
);
out("|---|---:|---:|---:|---:|---:|---:|---:|");
const trials = process.argv.slice(2);
if (!trials.length) {
  for (const trial of [
    "baseline",
    "pooled",
    "sync",
    "spread",
    "refill",
    "compact",
    "before",
  ]) {
    if (existsSync(dir + "/" + trial + ".jsonl")) trials.push(trial);
  }
}
const followUps = ["repeat", "flush", "maintained", "isolated"].filter((name) =>
  existsSync(dir + "/" + name + ".jsonl"),
);
for (const name of [...trials, "after", ...followUps]) {
  const b = rows(name + ".jsonl").at(-1);
  assert(
    b.clients === 12 &&
      b.driver === "fetch" &&
      b.keys === "v4" &&
      b.seconds >= 90,
  );
  const [start, end] = rows(name + "-io.jsonl");
  const delta = (key) => (end ? end[key] - start[key] : null);
  out(
    `| [${name}](${name}.jsonl) | ${b.opsPerSec.toFixed(2)} | ${b.errors} | ${b.p95.toFixed(2)} | ${b.p99.toFixed(2)} | ${end ? Math.round(delta("wal_bytes") / b.operations) : "—"} | ${delta("wal_writes") ?? "—"} | ${delta("checkpoints") ?? "—"} |`,
  );
  if (name === "after" && (b.opsPerSec <= 2400 || b.errors !== 0))
    process.exitCode = 1;
}
out(
  "\nWAL counters cover the whole primary including concurrent consumer and outbox activity. The legs ran sequentially on growing data.\n",
);
if (existsSync(dir + "/compact.jsonl")) {
  out(
    "Baseline used the previous write path. Pooled added compiled services and replay cache changes. Sync added the batch lock, payment fillfactor and open_datasync with 30-second checkpoints. Spread extended checkpoints to 120 seconds. Refill tried a 500-microsecond collection delay with 45-second checkpoints. Compact removed that delay and reduced broker memory. HTTP 503s ended that leg without a closing I/O sample.\n",
  );
  out(
    "After was measured directly after the faults with 1 GiB per PostgreSQL container. Repeat ran hours later. Flush tried fdatasync with backend flush hints disabled and a 2 MiB checkpoint flush interval. Maintained used open_datasync, 512 KiB backend and checkpoint flush intervals, serial VACUUM ANALYZE and CHECKPOINT. Isolated restored the 256 KiB checkpoint flush interval and repeated maintenance with the independent port 8080 development stack stopped. Both used the original HA endpoint and all replicas. Only After determines the immediate post-fault throughput gate. The first audit below covers through After.\n",
  );
}
out("## Paced failure run\n");
out(
  `${summary.operations} calls across ${summary.completed} payments in ${summary.seconds}s at ${summary.opsPerSec.toFixed(2)} ops/s. p95 ${summary.p95} ms and p99 ${summary.p99} ms. ${summary.retries} retries, ${summary.terminal} terminal errors. Longest interval between successful responses across all clients was ${summary.maxGap} ms. This is distinct from individual request latency.\n`,
);
out("| Component | Service | Largest gap during handoff (ms) | Rejoin (ms) |");
out("|---|---|---:|---:|");
for (const r of log.filter((x) => x.event === "restarted")) {
  const j = joins.find((x) => x.ms >= r.ms && x.service === r.service);
  out(
    `| ${r.kind} | ${r.service} | ${r.client?.worstGap ?? "—"} | ${j?.rejoinMs ?? "—"} |`,
  );
}
out("\n## Integrity after the capacity run\n");
assert(audit.length === 3 && consumers.length === 3);
for (const a of audit) {
  const c = consumers.find((x) => x.Member === a.Member);
  assert(
    a.balances === 0 &&
      a.exposures === 0 &&
      a.pending === 0 &&
      c.mismatched === 0 &&
      c.events === c.receipts,
  );
  out(
    `- ${a.Member} checked ${a.payments} payments and ${c.events} events. Zero journal or exposure mismatches and zero pending messages. Skipped ${c.skipped} duplicate deliveries.`,
  );
}
out(
  "\n[Fault timeline](soak.jsonl) · [Ledger](audit.jsonl) · [Projection](consumer.json) · [Go verification](tests.txt) · [VM pressure](pressure.jsonl)",
);
assert(joins.length === 3 && joins.every((x) => x.rejoinMs < 30000));
assert(summary.maxGap < 6334, "previous gap equaled or exceeded");

for (const [folder, trial] of [
  ["final", "Maintained"],
  ["isolated", "Isolated"],
]) {
  const path = dir + "/" + folder;
  if (!existsSync(path + "/tests.txt")) continue;
  const db = rows(folder + "/audit.jsonl");
  const kafka = JSON.parse(readFileSync(path + "/consumer.json"));
  assert(db.length === 3 && kafka.length === 3);
  assert(
    db.every(
      (a) =>
        a.payments === db[0].payments &&
        !a.balances &&
        !a.exposures &&
        !a.pending,
    ),
  );
  assert(
    kafka.every(
      (c) =>
        c.events === kafka[0].events &&
        c.events === c.receipts &&
        c.offset === c.events + c.skipped &&
        !c.mismatched,
    ),
  );
  out(
    `\nAfter ${trial}, all three copies matched on [${db[0].payments} payments](${folder}/audit.jsonl) and [${kafka[0].events} distinct events](${folder}/consumer.json). [Reconciliation tests](${folder}/tests.txt) checked the same fault-run acknowledgments.`,
  );
}
