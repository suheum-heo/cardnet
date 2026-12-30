// Separate post-soak probe. Check the old primary rejoins even after a
// checkpoint on the promoted member. Do not issue any manual promotion.
import { check, pg, fault } from "./failures.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
process.env.HA_BENCH = "1";
const { call } = await import("../sustained.mjs");
const log = (x) => console.log(JSON.stringify({ date: new Date(), ...x }));
const sql = (member, q) =>
  execFileSync(
    "./ha/ctl",
    [
      "exec",
      "-T",
      member,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-Atc",
      q,
    ],
    { encoding: "utf8" },
  ).trim();
const { postgres } = await check();
for (const x of postgres)
  assert.equal(sql(x.Member, "show wal_keep_size"), "256MB");
const old = postgres.find((x) => x.Role === "Leader").Member;
const key = crypto.randomUUID();
const request = {
  Action: "Authorize",
  Card: "4242",
  Currency: "USD",
  Merchant: 0,
  Amount: 100,
};
const p = await call("payment", request, key);
assert.equal(p.Status, "Authorized");
const test = fault("postgres", log, 45000);
const verify = async () => {
  for (let n = 0; n < 75; n++) {
    await sleep(1000);
    const leader = (await pg(old)).find(
      (x) => x.Role === "Leader" && x.State === "running" && x.Member !== old,
    );
    if (!leader) continue;
    sql(leader.Member, "CHECKPOINT");
    log({ event: "checkpoint", host: leader.Member });
    return;
  }
  throw Error("no new leader");
};
const checks = await Promise.allSettled([test, verify()]);
for (const x of checks) if (x.status === "rejected") throw x.reason;
assert.deepEqual(await call("payment", request, key), p);
const result = await call("payment", { ID: p.ID, Action: "Reverse" });
assert.equal(result.Status, "Reversed");
log({ event: "verified", id: p.ID });
