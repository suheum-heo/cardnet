import assert from "node:assert/strict";
process.env.HA_BENCH = "1";
const { call, responses } = await import("../sustained.mjs");
const key = crypto.randomUUID();
const req = {
  Action: "Authorize",
  Card: "4242",
  Currency: "USD",
  Merchant: 0,
  Amount: 123,
};
const replay = async (body, k) => {
  responses.clear();
  const results = await Promise.all(
    Array.from({ length: 24 }, () => call("payment", body, k)),
  );
  for (const x of results) assert.deepEqual(x, results[0]);
  assert.deepEqual([...responses.keys()].sort(), ["app", "app2", "app3"]);
  console.log(body.Action, results[0].ID, Object.fromEntries(responses));
  return results[0];
};
const p = await replay(req, key);
assert.equal(p.Status, "Authorized");
assert.equal(
  (await replay({ Action: "Reverse", ID: p.ID }, key + "-reverse")).Status,
  "Reversed",
);
await assert.rejects(call("payment", { ...req, Amount: 124 }, key), /409/);
// The writer may still have the earlier authorization cached. Its SQL
// compare-and-set must reject a new capture after the reversal.
await assert.rejects(
  call("payment", { ID: p.ID, Action: "Capture" }, crypto.randomUUID()),
  /409/,
);
assert.deepEqual(await call("payment", req, key), p);
