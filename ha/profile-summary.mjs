import fs from "node:fs";
const dir = "results/ha3/";
const read = (label, suffix) =>
  fs
    .readFileSync(dir + label + suffix, "utf8")
    .trim()
    .split("\n");
const fmt = (n) => Math.round(n * 100) / 100;
const results = [];
for (const label of process.argv.slice(2)) {
  const workload = read(label, ".jsonl").map(JSON.parse).at(-1);
  if (workload.errors !== 0) throw Error("load failed");
  const rows = read(label, "-io.jsonl").map(JSON.parse),
    a = rows[0],
    b = rows.at(-1);
  const d = (k) => b[k] - a[k];
  let waits = {};
  for (let row of read(label, "-waits.txt")) {
    const [k, v] = row.split("|");
    if (Number(v)) waits[k] = (waits[k] || 0) + Number(v);
  }
  const n = workload.operations,
    total = Object.values(waits).reduce((x, y) => x + y, 0);
  results.push({
    label,
    ops: fmt(workload.opsPerSec),
    p95: fmt(workload.p95),
    p99: fmt(workload.p99),
    operations: n,
    walBytesPerOp: fmt(d("wal_bytes") / n),
    fullPageImages: d("wal_fpi"),
    walSyncsPerThousand: fmt((d("wal_syncs") * 1000) / n),
    walSyncMsPerThousand: fmt((d("wal_sync_ms") * 1000) / n),
    walWriteMs: fmt(d("wal_write_ms")),
    walSyncMs: fmt(d("wal_sync_ms")),
    checkpoints: d("checkpoints"),
    checkpointBuffers: d("checkpoint_buffers"),
    checkpointWriteMs: d("checkpoint_write_ms"),
    checkpointSyncMs: d("checkpoint_sync_ms"),
    backendBufferWritesPerThousand: fmt((d("backend_buffers") * 1000) / n),
    dataReadMs: fmt(
      b.io["client backend"].read_ms - a.io["client backend"].read_ms,
    ),
    archiveErrors: d("archive_errors"),
    lockWaitPct: fmt(
      (((waits.transactionid || 0) + (waits.tuple || 0)) * 100) / total,
    ),
    waits,
  });
}
console.log(JSON.stringify(results, null, 2));
