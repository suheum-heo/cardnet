import assert from "node:assert/strict";
import test from "node:test";
import { orderedKey } from "./idempotency.mjs";

test("ordered request IDs use the Unix millisecond prefix and UUIDv7 variant", () => {
  const key = orderedKey(0x0123456789ab);
  assert.match(
    key,
    /^01234567-89ab-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert(key < orderedKey(0x0123456789ac));
});

test("key generation does not reuse a single ID within a millisecond", () => {
  const keys = Array.from({ length: 10000 }, () => orderedKey(1000));
  assert.equal(new Set(keys).size, keys.length);
});
