import { check, fault } from "./failures.mjs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
const ctl = (...args) =>
  execFileSync("./ha/ctl", args, { encoding: "utf8", timeout: 40000 }).trim();
const sql = (host, query) =>
  ctl(
    "exec",
    "-T",
    host,
    "psql",
    "-U",
    "postgres",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    query,
  );
const log = (data) =>
  console.log(JSON.stringify({ date: new Date(), ...data }));
const { postgres } = await check();
const leader = postgres.find((x) => x.Role === "Leader").Member;
const replica = postgres.find((x) => x.Role === "Replica").Member;
for (let { Member } of postgres) {
  assert.equal(sql(Member, "show archive_mode"), "on");
  assert.equal(
    ctl(
      "exec",
      "-T",
      "guard",
      "sh",
      "-c",
      "flock -n /fence/" + Member + " true; echo $?",
    ),
    "1",
  );
}
assert.match(sql(replica, "show restore_command"), /wal.py restore/);
const mark = crypto.randomUUID();
try {
  ctl("stop", "-t", "0", replica);
  sql(leader, "select pg_switch_wal()");
  const lsn = sql(leader, "select pg_create_restore_point('" + mark + "')");
  const segment = sql(leader, "select pg_walfile_name('" + lsn + "')");
  assert.match(segment, /^[A-F0-9]{24}$/);
  sql(leader, "select pg_switch_wal()");
  for (let i = 0; i < 30; i++) {
    if (
      sql(
        leader,
        "select count(*) from pg_ls_dir('/archive') n where n='" +
          segment +
          "'",
      ) === "1"
    )
      break;
    await sleep(500);
  }
  ctl("exec", "-T", leader, "test", "-s", "/archive/" + segment);
  log({ event: "archived", leader, replica, segment, lsn });
  ctl("start", replica);
  const state = await check();
  const logtext = ctl("logs", "--tail", "800", replica);
  assert(
    logtext.includes('restored log file "' + segment + '" from archive') ||
      logtext.includes("cardnet restored " + segment),
  );
  assert.equal(
    sql(replica, "select pg_last_wal_replay_lsn() >= '" + lsn + "'::pg_lsn"),
    "t",
  );
  log({ event: "restored", segment, state });
} finally {
  ctl("start", replica);
}
await fault("postgres", log, 16000);
