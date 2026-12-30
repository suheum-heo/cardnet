import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
const base = "http://127.0.0.1:8080/api/";
const run = crypto.randomUUID();
const sample = {
  Action: "Authorize",
  Amount: 100,
  Currency: "USD",
  Card: "4242",
  Merchant: 0,
};
async function post(body, key = crypto.randomUUID(), status = 200) {
  let r = await fetch(base + "payment", {
    method: "POST",
    headers: { "Idempotency-Key": key },
    body: JSON.stringify(body),
  });
  assert.equal(r.status, status);
  return status === 200 ? r.json() : r.text();
}
let copies = await Promise.all(
  Array.from({ length: 20 }, () => post(sample, run)),
);
for (let x of copies) assert.deepEqual(x, copies[0]);
await post({ ...sample, Amount: 2 }, run, 409);
let ID = copies[0].ID;
assert.equal(copies[0].Status, "Authorized", "Needs $1 available on Atlas");
for (const Action of ["Capture", "Clear", "Settle", "Chargeback"]) {
  const p = await post({ ID, Action });
  if (Action === "Chargeback") {
    let balances = {};
    for (let { Debit, Credit, Cents } of p.Journal) {
      balances[Debit] = (balances[Debit] || 0) + Cents;
      balances[Credit] = (balances[Credit] || 0) - Cents;
    }
    assert.equal(p.Journal.length, 6);
    assert(Object.values(balances).every((x) => x === 0));
  }
}
console.log(
  "20 concurrent requests, 1 payment. Key conflict rejected. Chargeback balances zero.",
);
let durations = [],
  ids = new Set(),
  start = performance.now();
await Promise.all(
  Array.from({ length: 8 }, async () => {
    for (let i = 0; i < 20; i++) {
      let t = performance.now();
      let x = await post(sample);
      durations.push(performance.now() - t);
      assert.equal(x.Status, "Authorized");
      ids.add(x.ID);
    }
  }),
);
let elapsed = performance.now() - start;
assert.equal(ids.size, 160);
durations.sort((a, b) => a - b);
console.log({
  authorizations: ids.size,
  tps: 160000 / elapsed,
  p95ms: durations[151],
  p99ms: durations[158],
});
for (let id of ids) await post({ ID: id, Action: "Reverse" });
if (process.argv.includes("--restart")) {
  let t = performance.now();
  await new Promise((resolve, reject) =>
    execFile("docker", ["compose", "restart", "app"], (err) =>
      err ? reject(err) : resolve(),
    ),
  );
  for (;;) {
    try {
      if ((await fetch(base + "state")).ok) break;
    } catch {}
    if (performance.now() - t > 60000) throw Error("Recovery timeout");
    await sleep(100);
  }
  console.log(
    "Restart command to first healthy snapshot (ms)",
    performance.now() - t,
  );
  assert.deepEqual(await post(sample, run), copies[0]);
}
