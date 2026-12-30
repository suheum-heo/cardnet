import { call } from "./sustained.mjs";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const lab = (...args) =>
  execFileSync("./lab", args, { encoding: "utf8", timeout: 60000 }).trim();
assert.equal(lab("port", "app", "8080"), "127.0.0.1:18080");
const post = (body, key) => call("payment", body, key);
const auth = {
  Action: "Authorize",
  Amount: 100,
  Card: "4242",
  Currency: "USD",
  Merchant: 1,
};
const many = (n, fn) => Promise.all(Array.from({ length: n }, fn));
const reverse = ({ ID }) => post({ Action: "Reverse", ID });
async function recover(service, test) {
  const id = lab("ps", "-aq", service);
  assert.match(id, /^[0-9a-f]{12,64}$/);
  let t = performance.now();
  execFileSync("docker", ["start", id], { timeout: 60000 });
  while (performance.now() - t < 60000) {
    try {
      if (await test()) {
        console.log(service, "recovery ms", Math.round(performance.now() - t));
        return;
      }
    } catch {}
    await sleep(150);
  }
  throw Error(service + " recovery timeout");
}
await call("live?on=false", {});
let key = crypto.randomUUID();
try {
  lab("stop", "redis");
  let t = performance.now();
  let copies = await many(32, () => post(auth, key));
  for (let p of copies) assert.deepEqual(p, copies[0]);
  console.log(
    "Redis offline: 32 identical responses in ms",
    Math.round(performance.now() - t),
  );
  await assert.rejects(post({ ...auth, Amount: 2 }, key), /409/);
  await reverse(copies[0]);
  let race = await many(20, () => post({ ...auth, Amount: 300000 }));
  let winners = race.filter((p) => p.Status === "Authorized");
  assert.equal(winners.length, 1);
  let contested = await Promise.allSettled(
    Array.from({ length: 12 }, () => reverse(winners[0])),
  );
  assert.equal(contested.filter((x) => x.status === "fulfilled").length, 1);
  assert(
    contested
      .filter((x) => x.status === "rejected")
      .every((x) => x.reason.message === "HTTP 409"),
  );
  console.log("Credit race: 1/20 approved, 1/12 reversals accepted");
  lab("stop", "kafka");
  for (let i = 0; i < 20; i++)
    await many(10, async () => {
      let p = await post(auth);
      for (let Action of ["Capture", "Clear", "Settle", "Refund"])
        p = await post({ ID: p.ID, Action });
      assert.equal(p.Status, "Refunded");
    });
  let pending = (await call("state")).pending;
  assert(pending >= 1000);
  console.log("Kafka offline: 200 full refund cycles, backlog", pending);
  lab("stop", "-t", "0", "app");
  await recover("app", async () => {
    let s = await call("state");
    return s.pending >= 1000;
  });
  await call("live?on=false", {});
  assert(
    !lab("ps", "--services", "--status", "running")
      .split("\n")
      .includes("redis"),
  );
  assert.deepEqual(await post(auth, key), copies[0]);
  assert(
    !lab("ps", "--services", "--status", "running")
      .split("\n")
      .includes("kafka"),
  );
  await recover("kafka", async () => (await call("state")).pending === 0);
  lab("stop", "db");
  let retry = crypto.randomUUID();
  await assert.rejects(post(auth, retry), /503/);
  await assert.rejects(call("state"), /503/);
  console.log("Postgres offline: writes and reads returned 503");
  await recover("db", () => call("state"));
  assert(
    !lab("ps", "--services", "--status", "running")
      .split("\n")
      .includes("redis"),
  );
  assert.deepEqual(await post(auth, key), copies[0]);
  await reverse(await post(auth, retry));
  console.log("Replay and retry passed with Redis still offline");
} finally {
  lab("start", "db", "redis", "kafka", "app");
}
