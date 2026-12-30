import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const read = (file) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
const [before, after] = process.argv.slice(2).map(read);
const a = before.at(-1),
  b = after.at(-1);
assert.equal(a.clients, b.clients);
assert(Math.abs(a.seconds - b.seconds) < 1);
for (const r of [a, b]) {
  assert.equal(r.operations, 2 * r.cycles);
  assert.equal(r.errors, 0);
}
console.log("# CardNet sustained load comparison\n");
console.log(
  "Two " +
    Math.round(a.seconds) +
    "-second runs with " +
    a.clients +
    " concurrent clients. One cycle includes authorization and reversal. Latency covers successful HTTP operations.\n",
);
console.log("| Metric | Baseline | Revised |\n|---|---:|---:|");
for (const [label, metric] of Object.entries({
  "Completed cycles": (r) => r.cycles,
  "API operations/s": (r) => r.opsPerSec.toFixed(1),
  "Cycles/s": (r) => (r.cycles / r.seconds).toFixed(1),
  "p95 ms": (r) => r.p95.toFixed(2),
  "p99 ms": (r) => r.p99.toFixed(2),
  Errors: (r) => r.errors,
  "Pending events at finish": (r) => r.pending,
}))
  console.log("|", label, "|", metric(a), "|", metric(b), "|");
console.log(
  "\nThroughput increased by a factor of " +
    (b.opsPerSec / a.opsPerSec).toFixed(2) +
    ". The p99 fell by " +
    (100 * (1 - b.p99 / a.p99)).toFixed(1) +
    "%.\n",
);
console.log(
  "| Elapsed s | Baseline ops/s | Revised ops/s | Baseline pending | Revised pending |\n|---:|---:|---:|---:|---:|",
);
for (let x of before.slice(0, -1)) {
  const y = after.find((v) => v.second === x.second);
  if (y)
    console.log(
      "|",
      x.second,
      "|",
      x.operations / 10,
      "|",
      y.operations / 10,
      "|",
      x.pending,
      "|",
      y.pending,
      "|",
    );
}
