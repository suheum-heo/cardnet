import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { check } from "./failures.mjs";
process.env.HA_BENCH = "1";
const { call } = await import("../sustained.mjs");
const dir = (process.env.CARDNET_RESULTS || "results/ha6") + "/";
const rows = readFileSync(dir + "soak.jsonl", "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
const summary = rows.find((x) => x.event === "summary");
assert(summary && summary.seconds >= 1800);
for (let i = 0; i < 120; i++) {
  const s = await call("state");
  assert(!s.live);
  if (!s.pending) break;
  await sleep(1000);
}
assert.equal((await call("state")).pending, 0);
const cluster = await check();
writeFileSync(dir + "cluster.json", JSON.stringify(cluster, null, 2) + "\n");
const ctl = (args, input) =>
  execFileSync("./ha/ctl", ["exec", "-T", ...args], {
    input,
    encoding: "utf8",
    timeout: 1000000,
  });
function auditQuery(host, query) {
  for (let i = 0; ; i++) {
    try {
      return ctl(
        [host, "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-U", "postgres"],
        "set work_mem='8MB';\n" + query,
      )
        .replace(/^SET\n/, "")
        .trim();
    } catch (e) {
      if (i >= 2 || !String(e.stderr).includes("conflict with recovery"))
        throw e;
      console.warn("Restarting canceled standby audit on", host);
    }
  }
}
const sql = (host, q) =>
  ctl(
    [host, "psql", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-U", "postgres"],
    q,
  ).trim();
const leader = cluster.postgres.find((m) => m.Role === "Leader").Member;
const segment = sql(
  leader,
  "select pg_walfile_name(pg_create_restore_point('cardnet_audit'));",
);
assert.match(segment, /^[0-9A-F]{24}$/);
sql(leader, "select pg_switch_wal();");
for (let n = 0; n < 60; n++) {
  if (
    sql(
      leader,
      "select count(*) from pg_ls_dir('/archive') x where x='" + segment + "';",
    ) === "1"
  )
    break;
  await sleep(500);
}
ctl([
  leader,
  "cmp",
  "/archive/" + segment,
  "/var/lib/postgresql/data/pg/pg_wal/" + segment,
]);
const archiveStats = cluster.postgres.map(({ Member }) => {
  const [files, bytes, failed, mode, restore] = sql(
    Member,
    `select count(*),sum((pg_stat_file('/archive/'||x)).size),
(select failed_count from pg_stat_archiver),current_setting('archive_mode'),current_setting('restore_command')
from pg_ls_dir('/archive') x where x ~ '^[A-F0-9]{24}$';`,
  ).split("|");
  assert(+files > 0 && mode === "on");
  return {
    Member,
    files: +files,
    bytes: +bytes,
    failed: +failed,
    mode,
    restore,
  };
});
assert(
  archiveStats.filter((x) => x.restore.includes("wal.py restore")).length >= 2,
);
writeFileSync(
  dir + "archive.json",
  JSON.stringify({ segment, leader, byteMatch: true, archiveStats }, null, 2) +
    "\n",
);
// The load generator logs only the first retry for each affected key.
const retried = [
  ...new Set(rows.filter((x) => x.event === "retry").map((x) => x.key)),
];
for (const key of retried) assert(/^[a-f0-9-]+:[0-9]+:[0-9]+:[0-4]$/.test(key));
let audit = "";
for (let i = 0; i < 120; i++) {
  if (
    sql(
      leader,
      "select (select count(*) from events) = (select next_offset-duplicates from consumer_cursor where partition_id=0);",
    ) === "t"
  )
    break;
  await sleep(1000);
}
let consumerAudit = [];

for (let { Member } of cluster.postgres) {
  const [events, receipts, offset, skipped, mismatched] = auditQuery(
    Member,
    readFileSync("ha/effects.sql", "utf8"),
  )
    .split("|")
    .map(Number);
  consumerAudit.push({ Member, events, receipts, offset, skipped, mismatched });
  writeFileSync(
    dir + "consumer.json",
    JSON.stringify(consumerAudit, null, 2) + "\n",
  );
  assert(
    events === receipts &&
      offset === events + skipped &&
      skipped >= 128 &&
      mismatched === 0,
  );
  const retryMatches = retried.length
    ? Number(
        sql(
          Member,
          "select count(distinct token) from events where token in (" +
            retried.map((key) => "'client:" + key + "'").join(",") +
            ");",
        ),
      )
    : 0;
  assert.equal(retryMatches, retried.length);
  const result = auditQuery(
    Member,
    readFileSync("audit.sql", "utf8") + "\nselect count(*) from outbox;",
  );
  const [[payments, balances], [exposures], [pending]] = result
    .trim()
    .split("\n")
    .map((s) => s.split("|").map(Number));
  audit +=
    JSON.stringify({
      Member,
      payments,
      balances,
      exposures,
      pending,
      retryMatches,
    }) + "\n";
  console.log(Member, result);
  writeFileSync(dir + "audit.jsonl", audit);
  assert(
    payments >= summary.completed &&
      balances === 0 &&
      exposures === 0 &&
      pending === 0,
  );
}
const tests = ctl([
  "-e",
  "VERIFY_LAB=yes",
  "-e",
  "SOAK_LOG=" + dir + "soak.jsonl",
  "app",
  "go",
  "test",
  "-v",
  "-count=1",
  "-timeout",
  "15m",
  ".",
]);
console.log(tests);
writeFileSync(dir + "tests.txt", tests);
const [, matched, duplicates] = tests.match(
  /verified (\d+) distinct PostgreSQL events in Kafka, (\d+) duplicate deliveries/,
);
for (const r of consumerAudit)
  assert(r.events === +matched && r.skipped === +duplicates);
assert.equal(summary.failures + summary.terminal, 0);
assert.equal(rows.filter((x) => x.event === "recovered").length, 11);
for (const kind of ["http", "db", "worker"]) {
  const events = rows.filter((x) => x.kind === kind);
  const down = events.find((x) => x.event === "degraded");
  const up = events.find((x) => x.event === "recovered");
  const restarted = events.find((x) => x.event === "restarted");
  assert(
    down.elected.next !== down.service &&
      up.after.active[kind] === down.elected.next,
  );
  assert(restarted.client.successes > 0 && restarted.ms - down.ms > 10000);
  assert(
    Object.values(restarted.responses).reduce((a, b) => a + b, 0) >
      Object.values(down.responses).reduce((a, b) => a + b, 0),
  );
  if (kind === "worker")
    assert(down.elected.endOffset > down.elected.startOffset);
}
const joins = rows.filter((x) => x.event === "rejoined");
assert.equal(joins.length, 3);

const down = rows.find((x) => x.event === "degraded" && x.kind === "api");
const samples = rows.filter(
  (x) =>
    x.event === "interval" && x.ms > down.ms + 2000 && x.ms < down.ms + 44000,
);
assert(samples.length >= 2);
for (const name of cluster.replicas) {
  const delta = samples.at(-1).responses[name] - samples[0].responses[name];
  assert(name === down.service ? delta === 0 : delta > 0);
  assert(summary.responses[name] > samples.at(-1).responses[name]);
}
assert.equal(
  Object.values(summary.responses).reduce((a, b) => a + b, 0),
  summary.operations,
);

const windows = rows.filter(
  (x) => x.kind === "postgres" && x.event === "restarted",
);
assert.equal(windows.length, 2);
for (const x of windows)
  assert(
    x.client.successes > 0 && x.client.worstGap < 10000,
    "client failover target missed",
  );
assert.equal(
  new Set(
    audit
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s).payments),
  ).size,
  1,
);
// Run every integrity assertion first, even when a performance target misses.
console.log("All accounting, delivery and handoff checks passed.");
for (const j of joins) assert(j.rejoinMs < 30000, JSON.stringify(j));
