import { orderedKey } from "./idempotency.mjs";
import React, { useState as state, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  Layers,
  CreditCard,
  ChevronDown,
  ArrowUpRight,
  Wifi,
  LayoutDashboard,
  ArrowLeftRight,
  BookOpen,
  Pause,
  Play,
  Plus,
  Search,
  Store,
  Landmark,
  Network,
  Building2,
  X,
  ChevronRight,
  Activity,
  CircleCheck,
  Wallet,
  Clock,
  FlaskConical,
  Coffee,
  Smartphone,
  Car,
  ShoppingCart,
  House,
  Shirt,
  Music,
  Plane,
} from "lucide-react";
import "@fontsource-variable/inter";
import "./style.css";
const demo = Boolean(window.demoRequest);
const request = window.demoRequest || window.fetch.bind(window);
const short = (id) => (id?.length > 15 ? "TX-" + id.slice(-10) : id);
const money = (n, c = "USD") =>
  new Intl.NumberFormat("en-US", { currency: c, style: "currency" }).format(
    n / 100,
  );
const actions = {
  Authorized: ["Capture", "Reverse"],
  Captured: ["Clear"],
  Cleared: ["Settle"],
  Settled: ["Refund", "Chargeback"],
};
const nav = ["Overview", "Transactions", "Ledger"];
const total = (a, f) => a.reduce((s, x) => s + f(x), 0);
function Spark({ data, color }) {
  let lo = Math.min(...data),
    range = Math.max(...data) - lo || 1;
  const points = data
    .map((v, i) => [i * 4, 36 - (32 * (v - lo)) / range].join(","))
    .join(" ");
  return (
    <svg
      className="spark"
      aria-hidden="true"
      preserveAspectRatio="none"
      width="84"
      height="42"
      viewBox="0 0 84 42"
    >
      <defs>
        <linearGradient id={"g" + color.slice(1)} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".24" />
          <stop offset="100%" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon
        points={"0,42 " + points + " 84,42"}
        fill={"url(#g" + color.slice(1) + ")"}
      />
      <polyline
        points={points}
        stroke={color}
        fill="none"
        strokeWidth="1.8"
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </svg>
  );
}
function App() {
  let [data, set] = state(),
    [page, go] = state(0),
    [query, search] = state(""),
    [filter, choose] = state(""),
    [selected, open] = state(null),
    [error, warn] = state(""),
    [busy, lock] = state(false),
    [offline, disconnect] = state(false);
  async function refresh() {
    try {
      let r = await request("/api/state");
      if (!r.ok) throw Error();
      set(await r.json());
      disconnect(false);
    } catch {
      disconnect(true);
    }
  }
  useEffect(() => {
    refresh();
    let t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, []);
  async function submit(body) {
    lock(true);
    warn("");
    let key = orderedKey();
    try {
      for (let i = 0; i < 3; i++) {
        try {
          let r = await request("/api/payment", {
            method: "POST",
            headers: { "Idempotency-Key": key },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(5000),
          });
          if (r.status >= 500) throw Error();
          if (!r.ok) {
            warn(await r.text());
            return;
          }
          open(await r.json());
          await refresh();
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 250 * (i + 1)));
        }
      }
      warn("Response lost. Check transactions before submitting again.");
    } finally {
      lock(false);
    }
  }
  if (!data)
    return <main>{offline ? "Reconnecting…" : "Loading network…"}</main>;
  let { rows, live, merchants, pending } = data;
  let p =
    rows.find(
      (x) =>
        x.ID === selected?.ID && x.History.length >= selected.History.length,
    ) || selected;
  let list = rows.filter(
    (x) =>
      (!filter || filter === x.Status) &&
      [x.ID, x.Name, x.MCC, x.Card]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      (page !== 2 || x.Journal),
  );
  let recent = rows.filter((x) => Date.now() - x.At < 900000);
  let metrics = [
    [
      "Payment volume",
      Wallet,
      "#635bff",
      (a) => total(a, (x) => (x.Status === "Declined" ? 0 : x.USD)),
      money,
    ],
    ["Transactions", ArrowLeftRight, "#1684ec", (a) => a.length, String],
    [
      "Approval rate",
      CircleCheck,
      "#039b79",
      (a) =>
        (100 * a.filter((x) => x.Status !== "Declined").length) /
        (a.length || 1),
      (v) => v.toFixed(1) + "%",
    ],
    [
      "Active holds",
      Clock,
      "#b453ed",
      (a) =>
        total(a, (x) =>
          ["Authorized", "Captured"].includes(x.Status) ? x.USD : 0,
        ),
      money,
    ],
  ];
  let close = () => {
    open(null);
    warn("");
  };
  return (
    <>
      <aside>
        <strong>
          <i className="brand">
            <Layers size={22} />
          </i>
          CardNet
        </strong>
        <nav aria-label="Workspace">
          {nav.map((n, i) => {
            let Icon = [LayoutDashboard, ArrowLeftRight, BookOpen][i];
            return (
              <button
                key={n}
                className={i === page ? "active" : ""}
                onClick={() => {
                  go(i);
                  search("");
                  choose("");
                }}
              >
                <Icon />
                {n}
              </button>
            );
          })}
        </nav>
        <footer>
          <FlaskConical />
          {demo ? "Browser demo" : "Simulation mode"}
        </footer>
        {demo && (
          <a
            href="https://github.com/suheum-heo/cardnet"
            target="_blank"
            rel="noreferrer"
          >
            Source <ArrowUpRight />
          </a>
        )}
      </aside>
      <main>
        <header>
          <div className="title">
            <h1>{page ? nav[page] : "Network overview"}</h1>
            <p>
              {page
                ? "Latest " + rows.length + " payments"
                : "Last 15 minutes · USD equivalent"}
              {demo ? " · Resets on reload" : ""}
            </p>
          </div>
          <div>
            <button
              onClick={async () => {
                await request("/api/live?on=" + !live, { method: "POST" });
                refresh();
              }}
            >
              {live ? <Pause /> : <Play />}
              {live ? "Pause" : "Resume"} traffic
            </button>
            <button className="primary" onClick={() => open({})}>
              <Plus />
              New transaction
            </button>
          </div>
        </header>
        {offline && <p>Connection lost. Retrying…</p>}
        {!page && (
          <>
            <section className="metrics">
              {metrics.map(([label, Icon, color, f, fmt]) => (
                <article key={label}>
                  <div>
                    <Icon color={color} />
                    {label}
                  </div>
                  <b>{fmt(f(recent))}</b>

                  <Spark
                    color={color}
                    data={Array.from({ length: 22 }, (_, i) =>
                      f(
                        recent.filter(
                          (x) =>
                            Math.floor((Date.now() - x.At) / 41000) === 21 - i,
                        ),
                      ),
                    )}
                  />
                </article>
              ))}
            </section>
            <section>
              <h2>
                <Activity />
                Authorization flow
                <span className={live && !offline ? "live" : ""}>
                  <i /> {offline ? "Offline" : live ? "Live" : "Paused"}
                </span>
              </h2>
              <div className={"route " + (live && !offline ? "moving" : "")}>
                {[Store, Landmark, Network, Building2].map((Icon, i) => (
                  <React.Fragment key={i}>
                    {i > 0 && (
                      <div className="rail">
                        <i />
                        <i />
                      </div>
                    )}
                    <div className={"station node" + i}>
                      {i === 2 ? (
                        <div className="card">
                          <span>
                            <Layers />
                            CardNet
                          </span>
                          <Wifi />
                          <div className="chip" />
                          <small>•••• {rows[0]?.Card}</small>
                        </div>
                      ) : (
                        <div>
                          <Icon size={27} />
                        </div>
                      )}
                      <b>
                        {["Merchant", "Acquirer", "Card network", "Issuer"][i]}
                      </b>
                      <small>
                        {
                          [
                            rows[0]?.Name,
                            rows[0]?.Acquirer,
                            "CardNet",
                            rows[0]?.Issuer,
                          ][i]
                        }
                      </small>
                    </div>
                  </React.Fragment>
                ))}
              </div>
              <div className="strip">
                <span>Latest authorization</span>
                <button onClick={() => open(rows[0])}>
                  {short(rows[0]?.ID)} <ArrowUpRight />
                </button>
                <b className={"badge " + rows[0]?.History[0]}>
                  {rows[0]?.History[0]}
                </b>
                <span>
                  {demo ? "Local simulation" : "Kafka queue · " + pending}
                </span>
              </div>
            </section>
          </>
        )}
        <section>
          <h2>
            {page === 2
              ? "Journal entries · USD"
              : page
                ? "All transactions"
                : "Recent transactions"}
            <div className="tools">
              <label>
                <Search />
                <input
                  placeholder="Search transactions"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
              </label>
              <select
                aria-label="Status"
                value={filter}
                onChange={(e) => choose(e.target.value)}
              >
                <option value="">All statuses</option>
                {Object.keys(actions)
                  .concat(["Declined", "Refunded", "Chargeback", "Reversed"])
                  .map((s) => (
                    <option key={s}>{s}</option>
                  ))}
              </select>
            </div>
          </h2>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  {(page === 2
                    ? ["Transaction ID", "Debit", "Credit", "Amount"]
                    : [
                        "Merchant",
                        "Transaction ID",
                        "Amount",
                        "Status",
                        "Time",
                        "",
                      ]
                  ).map((s) => (
                    <th key={s}>{s}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.slice(0, page ? 1000 : 10).map((x) => {
                  let Icon = [
                    Coffee,
                    Smartphone,
                    Car,
                    ShoppingCart,
                    House,
                    Shirt,
                    Music,
                    Plane,
                  ][x.Merchant];
                  let id = (
                    <button title={x.ID} onClick={() => open(x)}>
                      {short(x.ID)}
                    </button>
                  );
                  return page === 2 ? (
                    x.Journal.map((j, i) => (
                      <tr key={x.ID + i}>
                        <td>{id}</td>
                        <td>{j.Debit}</td>
                        <td>{j.Credit}</td>
                        <td>{money(j.Cents)}</td>
                      </tr>
                    ))
                  ) : (
                    <tr key={x.ID} onClick={() => open(x)}>
                      <td>
                        <div>
                          <em className={"c" + x.Merchant}>
                            <Icon />
                          </em>
                          {x.Name}
                        </div>
                      </td>
                      <td>{id}</td>
                      <td>
                        {money(x.Amount, x.Currency)}{" "}
                        <small>{x.Currency}</small>
                      </td>
                      <td>
                        <span className={"badge " + x.Status}>{x.Status}</span>
                      </td>
                      <td>{new Date(x.At).toLocaleTimeString("en-GB")}</td>
                      <td>
                        <ChevronRight />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!list.length && (
            <p>No matches in the latest {rows.length} payments.</p>
          )}
          {!page && (
            <button className="more" onClick={() => go(1)}>
              View all transactions <ChevronRight />
            </button>
          )}
        </section>
        {page > 0 && (
          <p>Showing matches from the latest {rows.length} payments.</p>
        )}
      </main>
      {p && (
        <dialog
          aria-label={p.ID ? "Transaction details" : "New transaction"}
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={close}
        >
          <h2>
            {p.ID ? "Transaction details" : "New transaction"}
            <button aria-label="Close" onClick={close}>
              <X />
            </button>
          </h2>
          {p.ID ? (
            <>
              <code>{p.ID}</code>
              <h1>
                {money(p.Amount, p.Currency)} · {p.Name}
              </h1>
              <p>{p.History.join(" → ")}</p>
              {p.Status === "Declined" && <p>Credit limit exceeded</p>}
              {Object.entries({
                "Merchant category": p.MCC,
                Acquirer: p.Acquirer,
                Issuer: p.Issuer + " •••• " + p.Card,
                "USD equivalent": money(p.USD),
                Hold: money(
                  ["Authorized", "Captured"].includes(p.Status) ? p.USD : 0,
                ),
                Interchange: money(p.Interchange),
                "Network fee": money(p.Fee),
              }).map(([k, v]) => (
                <div className="line" key={k}>
                  {k}
                  <b>{v}</b>
                </div>
              ))}
              {p.Journal?.map((j, i) => (
                <div className="line" key={i}>
                  {j.Debit} → {j.Credit}
                  <b>{money(j.Cents)}</b>
                </div>
              ))}
              <div className="buttons">
                {actions[p.Status]?.map((a, i) => (
                  <button
                    disabled={busy}
                    className={i ? "" : "primary"}
                    key={a}
                    onClick={() => submit({ ID: p.ID, Action: a })}
                  >
                    {a}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                let f = new FormData(e.target);
                submit({
                  Action: "Authorize",
                  Card: f.get("card"),
                  Amount: Math.round(+f.get("amount") * 100),
                  Merchant: +f.get("merchant"),
                  Currency: f.get("currency"),
                });
              }}
            >
              <label>
                Merchant
                <select name="merchant">
                  {merchants.map((n, i) => (
                    <option key={n} value={i}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Test card · $5,000 credit limit
                <select name="card">
                  <option value="4242">Atlas Bank •••• 4242</option>
                  <option value="8156">Summit Bank •••• 8156</option>
                </select>
              </label>
              <label>
                Amount
                <input
                  name="amount"
                  required
                  type="number"
                  step=".01"
                  min=".01"
                  max="1000000"
                  defaultValue="42.50"
                />
              </label>
              <label>
                Currency
                <select name="currency">
                  {["USD", "EUR", "GBP", "CAD"].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <button disabled={busy} className="primary">
                Authorize payment
              </button>
            </form>
          )}
          {error && <p role="alert">{error}</p>}
        </dialog>
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
