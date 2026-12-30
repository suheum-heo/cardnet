import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
const run = promisify(execFile);
const ctl = async (...args) =>
  (await run("./ha/ctl", args, { timeout: 35000 })).stdout.trim();
const other = (service, skip) =>
  [1, 2, 3].map((i) => service + i).find((x) => x !== skip);
export async function pg(skip) {
  return JSON.parse(
    await ctl(
      "exec",
      "-T",
      other("pg", skip),
      "patronictl",
      "-c",
      "/etc/cardnet.yml",
      "list",
      "-f",
      "json",
    ),
  );
}
export async function kafka(skip) {
  let host = other("k", skip);
  if (process.env.CARDNET_COMPILED === "1") {
    return JSON.parse(
      await ctl("exec", "-T", "app", "/opt/bin/broker-status", host + ":9092"),
    );
  }
  let desc = await ctl(
    "exec",
    "-T",
    host,
    "/opt/kafka/bin/kafka-topics.sh",
    "--bootstrap-server",
    host + ":9092",
    "--describe",
    "--topic",
    "payments",
  );
  assert(
    desc.includes("ReplicationFactor: 3") &&
      desc.includes("min.insync.replicas=2"),
  );
  const leader = desc.match(/Leader:\s*([123])/);
  assert(leader);
  return {
    leader: "k" + leader[1],
    isr: desc
      .match(/Isr:\s*([\d,]+)/)[1]
      .split(",")
      .map((n) => "k" + n),
  };
}
async function waitFor(probe, valid) {
  let deadline = performance.now() + 90000,
    why;
  while (performance.now() < deadline) {
    try {
      let v = await probe();
      if (valid(v)) return v;
      why = JSON.stringify(v);
    } catch (e) {
      why = e.message;
    }
    await sleep(1000);
  }
  throw Error("Cluster did not converge: " + why);
}
const primary = (members) =>
  members.find((x) => x.Role === "Leader" && x.State === "running")?.Member;
const healthy = (m) =>
  m.length === 3 &&
  primary(m) &&
  m.filter((x) => x.State === "streaming" && x["Lag in MB"] === 0).length ===
    2 &&
  m.some((x) => x.Role === "Sync Standby");
const pairs = {
  http: ["http1", "http2"],
  db: ["db1", "db2"],
  worker: ["worker", "worker2"],
};
async function owner(role) {
  const leader = await ctl(
    "exec",
    "-T",
    role === "worker" ? "app" : "lb",
    "cat",
    "/run/cardnet/" + role + ".owner",
  );
  assert(pairs[role].includes(leader));
  return leader;
}
async function cursor() {
  const primaryNode = primary(await pg());
  return Number(
    await ctl(
      "exec",
      "-T",
      primaryNode,
      "psql",
      "-U",
      "postgres",
      "-Atc",
      "select next_offset from consumer_cursor where partition_id=0",
    ),
  );
}
async function ready() {
  const res = await fetch("http://127.0.0.1:19080/ready", {
    signal: AbortSignal.timeout(2000),
  });
  await res.text();
  assert(res.ok);
}
export async function check() {
  assert.equal(await ctl("port", "lb", "8080"), "127.0.0.1:19080");
  const replicas = await waitFor(
    async () => {
      const names = new Set();
      for (let i = 0; i < 9; i++) {
        const r = await fetch("http://127.0.0.1:19080/ready", {
          signal: AbortSignal.timeout(1500),
        });
        await r.text();
        if (r.ok) names.add(r.headers.get("x-cardnet-replica"));
        if (names.size === 3) break;
      }
      return [...names].sort();
    },
    (names) => names.join(",") === "app,app2,app3",
  );
  const running = (await ctl("ps", "--status", "running", "--services")).split(
    "\n",
  );
  for (const node of Object.values(pairs).flat())
    assert(running.includes(node), node);
  const active = Object.fromEntries(
    await Promise.all(
      Object.keys(pairs).map(async (role) => [role, await owner(role)]),
    ),
  );
  return {
    active,
    replicas,
    postgres: await waitFor(pg, healthy),
    kafka: await waitFor(kafka, (k) => k.isr.length === 3),
  };
}
export async function fault(kind, log, hold = 45000) {
  const before = await check();
  const service =
    before.active[kind] ??
    (kind === "postgres"
      ? primary(before.postgres)
      : kind === "standby"
        ? before.postgres.find((x) => x.Role === "Sync Standby").Member
        : kind === "broker"
          ? before.kafka.leader
          : kind === "api"
            ? "app2"
            : "redis");
  log({ event: "stopping", service, kind, before });
  let restart,
    t = performance.now();
  try {
    await ctl("stop", "-t", "0", service);
    let elected;
    if (pairs[kind]) {
      const next = pairs[kind].find((x) => x !== service);
      await waitFor(
        () => owner(kind),
        (x) => x === next,
      );
      await waitFor(async () => {
        await ready();
        return true;
      }, Boolean);
      elected = { next };
      if (kind === "worker") {
        elected.startOffset = await cursor();
        elected.endOffset = await waitFor(
          cursor,
          (n) => n > elected.startOffset,
        );
      }
    } else if (kind === "postgres" || kind === "standby") {
      elected = await waitFor(
        () => pg(service),
        (m) =>
          primary(m) &&
          primary(m) !== service &&
          m.some(
            (x) =>
              x.Member !== service &&
              x.Role === "Sync Standby" &&
              x.State === "streaming",
          ),
      );
      if (kind === "postgres")
        assert.equal(
          primary(elected),
          before.postgres.find((x) => x.Role === "Sync Standby").Member,
        );
    } else if (kind === "broker") {
      elected = await waitFor(
        () => kafka(service),
        (k) =>
          k.leader !== service &&
          k.isr.length === 2 &&
          !k.isr.includes(service),
      );
    }
    log({
      event: "degraded",
      kind,
      service,
      elected,
      observedMs: Math.round(performance.now() - t),
    });
    await sleep(Math.max(0, hold - (performance.now() - t)));
    assert(
      !(await ctl("ps", "--services", "--status", "running"))
        .split("\n")
        .includes(service),
    );
  } finally {
    restart = performance.now();
    await ctl("start", service);
    log({ event: "restarted", kind, service });
  }
  if (kind === "postgres" || kind === "standby") {
    const members = await waitFor(pg, healthy);
    log({
      event: "rejoined",
      service,
      kind,
      rejoinMs: Math.ceil(performance.now() - restart),
      members,
    });
  }
  log({ event: "recovered", service, kind, after: await check() });
}
if (import.meta.main)
  for (let kind of ["postgres", "broker"])
    await fault(
      kind,
      (x) => console.log(JSON.stringify({ date: new Date(), ...x })),
      18000,
    );
