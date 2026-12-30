import { request, Agent } from "node:http";
const native = import.meta.main && process.env.HTTP_DRIVER === "native";
const pool = new Agent({ keepAlive: true });
function nativeCall(path, opts) {
  return new Promise((resolve, reject) => {
    const req = request(
      base + path,
      {
        method: opts.method,
        headers: opts.headers,
        signal: opts.signal,
        agent: pool,
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            headers: { get: (name) => res.headers[name] },
            json: () => JSON.parse(text),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}
import { setTimeout as sleep } from "node:timers/promises";
import { orderedKey } from "./idempotency.mjs";
const keys = process.env.ORDERED_KEYS === "1" ? "v7" : "v4";
export const base =
  process.env.HA_BENCH === "1"
    ? "http://127.0.0.1:19080/api/"
    : "http://127.0.0.1:18080/api/";
export const responses = new Map();
export async function call(path, body, key) {
  const opts = {
    method: body ? "POST" : "GET",
    body: body && JSON.stringify(body),
    headers: {
      "Idempotency-Key":
        key || (keys === "v7" ? orderedKey() : crypto.randomUUID()),
    },
    signal: AbortSignal.timeout(10000),
  };
  const r = native
    ? await nativeCall(path, opts)
    : await fetch(base + path, opts);
  if (!r.ok) throw Error("HTTP " + r.status);
  const replica = r.headers.get("x-cardnet-replica");
  if (path === "payment" && replica)
    responses.set(replica, (responses.get(replica) || 0) + 1);
  return path.startsWith("live") ? null : r.json();
}
if (import.meta.main) {
  await call("live?on=false", {});
  await sleep(1500);
  const duration = Number(process.argv[2] || 90) * 1000,
    clients = Number(process.argv[3] || 12);
  if (!Number.isInteger(clients) || clients < 1 || clients > 128)
    throw Error("Choose 1 to 128 clients");
  let start = performance.now(),
    times = [],
    window = [],
    cycles = 0,
    errors = 0;
  function report(values) {
    values.sort((a, b) => a - b);
    return {
      operations: values.length,
      p95: values[Math.ceil(values.length * 0.95) - 1],
      p99: values[Math.ceil(values.length * 0.99) - 1],
    };
  }
  let timer = setInterval(async () => {
    let batch = window;
    window = [];
    try {
      console.log(
        JSON.stringify({
          second: Math.round((performance.now() - start) / 1000),
          ...report(batch),
          pending: (await call("state")).pending,
        }),
      );
    } catch (e) {
      console.error(e);
    }
  }, 10000);
  await Promise.all(
    Array.from({ length: clients }, async (_, i) => {
      while (performance.now() < start + duration) {
        let ID;
        for (let Action of ["Authorize", "Reverse"]) {
          let t = performance.now();
          try {
            let p = await call(
              "payment",
              ID
                ? { Action, ID }
                : {
                    Action,
                    Card: i % 2 ? "4242" : "8156",
                    Merchant: 3,
                    Currency: "USD",
                    Amount: 100,
                  },
            );
            if (p.Status !== (ID ? "Reversed" : "Authorized"))
              throw Error(p.Status);
            ID = p.ID;
            let ms = performance.now() - t;
            times.push(ms);
            window.push(ms);
          } catch (e) {
            if (!errors++) console.error(e);
            break;
          }
          if (Action === "Reverse") cycles++;
        }
      }
    }),
  );
  clearInterval(timer);
  let seconds = (performance.now() - start) / 1000;
  console.log(
    JSON.stringify({
      clients,
      keys,
      driver: native ? "native" : "fetch",
      replicas: Object.fromEntries(responses),
      seconds,
      cycles,
      errors,
      opsPerSec: times.length / seconds,
      ...report(times),
      pending: (await call("state")).pending,
    }),
  );
  if (errors) process.exitCode = 1;
}
