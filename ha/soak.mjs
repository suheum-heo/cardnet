import { check, fault } from "./failures.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
process.env.HA_BENCH = "1";
const { call, responses } = await import("../sustained.mjs");
const cluster = await check();
await call("live?on=false", {});
const run = crypto.randomUUID(),
  duration = 1800000,
  clients = 12,
  period = 120;
const plan = [
  [180, "broker"],
  [300, "http"],
  [420, "postgres"],
  [540, "api"],
  [660, "redis"],
  [780, "db"],
  [900, "standby"],
  [1020, "worker"],
  [1140, "broker"],
  [1380, "postgres"],
  [1620, "broker"],
];
let start = performance.now();
const elapsed = () => Math.round(performance.now() - start);
let primaryWindow = null;
const log = (x) => {
  if (
    x.event === "stopping" &&
    ["postgres", "http", "db", "worker"].includes(x.kind)
  ) {
    primaryWindow = {
      service: x.service,
      startMs: elapsed(),
      worstGap: 0,
      successes: 0,
    };
  }
  if (
    x.event === "restarted" &&
    ["postgres", "http", "db", "worker"].includes(x.kind) &&
    primaryWindow
  ) {
    x.client = primaryWindow;
    primaryWindow = null;
  }
  console.log(
    JSON.stringify({
      date: new Date(),
      ms: elapsed(),
      responses: Object.fromEntries(responses),
      ...x,
    }),
  );
};
log({ event: "start", cluster, run, clients, duration, period, plan });
let completed = 0,
  attempts = 0,
  retries = 0,
  terminal = 0,
  failures = 0,
  maxGap = 0,
  last = 0,
  peak = 0;
const latencies = [],
  digests = Array.from({ length: clients }, () => createHash("sha256"));
function stats(v) {
  v.sort((a, b) => a - b);
  const pct = (n) => v[Math.ceil(n * v.length) - 1];
  return {
    operations: v.length,
    p50: pct(0.5),
    p95: pct(0.95),
    p99: pct(0.99),
    max: v.at(-1),
  };
}
let prior = 0,
  prevRetry = 0;
async function sample() {
  const batch = latencies.slice(prior);
  prior = latencies.length;
  let extra = retries - prevRetry;
  prevRetry = retries;
  const at = elapsed();
  let pending = null;
  try {
    pending = (await call("state")).pending;
    peak = Math.max(pending, peak);
  } catch {}
  log({
    event: "interval",
    at,
    ...stats(batch),
    retries: extra,
    pending,
    completed,
  });
}
let timer = setInterval(sample, 10000);
async function phase() {
  for (let [sec, kind] of plan) {
    await sleep(Math.max(0, sec * 1000 - elapsed()));
    try {
      await fault(kind, log);
    } catch (e) {
      failures++;
      log({ event: "faultError", kind, message: e.message });
      return;
    }
  }
}
async function worker(i) {
  await sleep((i * period) / clients);
  for (let seq = 0; elapsed() < duration; seq++) {
    const t = performance.now();
    let ID;
    let final = seq % 2 ? "Chargeback" : "Refund";
    for (const [j, Action] of [
      "Authorize",
      "Capture",
      "Clear",
      "Settle",
      final,
    ].entries()) {
      const key = [run, i, seq, j].join(":");
      const body = ID
        ? { ID, Action }
        : {
            Action,
            Card: i % 2 ? "4242" : "8156",
            Currency: ["USD", "EUR", "GBP", "CAD"][seq % 4],
            Amount: 1000 + (seq % 5000),
            Merchant: seq % 8,
          };
      const began = performance.now();
      let p;
      for (let n = 0; ; n++) {
        attempts++;
        try {
          p = await call("payment", body, key);
          break;
        } catch (e) {
          if (/^HTTP 4/.test(e.message) || performance.now() - began > 90000) {
            terminal++;
            log({ event: "terminal", key, error: e.message });
            return;
          }
          retries++;
          if (!n) log({ event: "retry", key, error: e.message });
          await sleep(Math.min(1000, 100 * 2 ** n) + Math.random() * 50);
        }
      }
      assert.equal(
        p.Status,
        [
          "Authorized",
          "Captured",
          "Cleared",
          "Settled",
          seq % 2 ? "Chargeback" : "Refunded",
        ][j],
      );
      if (ID) assert.equal(p.ID, ID);
      ID = p.ID;
      digests[i].update(key + " " + ID + " " + p.Status + "\n");
      const at = elapsed(),
        gap = at - last;
      if (primaryWindow) {
        primaryWindow.worstGap = Math.max(gap, primaryWindow.worstGap);
        primaryWindow.successes++;
      }
      if (gap > 500) log({ event: "gap", gap });
      last = at;
      maxGap = Math.max(maxGap, gap);
      latencies.push(Math.round((performance.now() - began) * 1000) / 1000);
    }
    completed++;
    await sleep(Math.max(0, period - (performance.now() - t)));
  }
}
await Promise.all([
  phase(),
  ...Array.from({ length: clients }, (_, i) => worker(i)),
]);
clearInterval(timer);
let seconds = elapsed() / 1000;
await sample();
log({
  event: "summary",
  run,
  seconds,
  attempts,
  retries,
  terminal,
  failures,
  peak,
  maxGap,
  completed,
  ...stats(latencies),
  opsPerSec: latencies.length / seconds,
  digests: digests.map((d) => d.digest("hex")),
});
if (failures || terminal || latencies.length !== 5 * completed)
  process.exitCode = 1;
