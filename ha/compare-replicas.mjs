// Mirror the 12-client workload with only the active API count changed.
// Alternate in ABBA order to limit warmup and host drift.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { check } from "./failures.mjs";
const ctl = (...args) => execFileSync("./ha/ctl", args, { timeout: 60000 });
const base = "http://127.0.0.1:19080/ready";
await check();
let stopped = false;
async function start() {
  ctl("start", "app2", "app3");
  await check();
  stopped = false;
}
try {
  for (const [i, n] of [3, 1, 1, 3].entries()) {
    if (n === 1 && !stopped) {
      stopped = true;
      ctl("stop", "app2", "app3");
      await sleep(2000);
    }
    if (n === 3 && stopped) await start();
    const names = new Set();
    for (let j = 0; j < 12; j++) {
      const res = await fetch(base, { signal: AbortSignal.timeout(3000) });
      assert(res.ok);
      await res.text();
      names.add(res.headers.get("x-cardnet-replica"));
    }
    assert.equal(names.size, n);
    const log = execFileSync(process.execPath, ["sustained.mjs", "90"], {
      encoding: "utf8",
      env: { ...process.env, HA_BENCH: "1" },
      timeout: 150000,
    });
    writeFileSync("results/ha5/paired-" + i + ".jsonl", log);
    const result = JSON.parse(log.trim().split("\n").at(-1));
    assert.equal(result.errors, 0);
    console.log(JSON.stringify({ i, n, backends: [...names], ...result }));
  }
} finally {
  if (stopped) await start();
}
