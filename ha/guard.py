"""Local Docker volume fencing. Never act on a timeout or a failed health probe."""
import base64
import fcntl
import json
import os
import time
import urllib.request

NODES = ("pg1", "pg2", "pg3")
PREFIX = "/service/cardnet/"


def b64(value):
    return base64.b64encode(value.encode()).decode()


def request(url, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data, {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=1) as response:
        return json.load(response)


def etcd(endpoint, body):
    for i in range(1, 4):
        try:
            return request(f"http://etcd{i}:2379/v3/kv/{endpoint}", body)
        except OSError:
            if i == 3:
                raise


def state():
    rows = etcd("range", {"key": b64(PREFIX), "range_end": b64(PREFIX[:-1] + "0")})
    return {base64.b64decode(row["key"]).decode()[len(PREFIX):]: row
            for row in rows.get("kvs", [])}


def value(row):
    return base64.b64decode(row["value"]).decode()


def check():
    rows = state()
    if "leader" not in rows or "sync" not in rows:
        return
    old = value(rows["leader"])
    sync = json.loads(value(rows["sync"]))
    candidate = sync.get("sync_standby")
    if old not in NODES or candidate not in NODES or old == candidate or sync.get("leader") != old:
        return
    member = "members/" + old
    if member not in rows or not rows["leader"].get("lease") or rows[member].get("lease") != rows["leader"]["lease"]:
        return
    # Each PID 1 holds its own exclusive lock for the lifetime of the container.
    # Holding the same inode also blocks re-entry until the compare-and-delete ends.
    with open(f"/fence/{old}", "r+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        time.sleep(0.5)
        replica = request(f"http://{candidate}:8008/patroni")
        if (replica.get("role") != "replica" or replica.get("state") != "running"
                or replica.get("xlog", {}).get("paused", True)
                or replica.get("database_system_identifier") != value(rows["initialize"])):
            return
        # A restarted leader, changed sync set or recreated cluster invalidates this observation.
        comparisons = [{"key": rows[k]["key"], "target": "MOD", "result": "EQUAL",
                        "mod_revision": rows[k]["mod_revision"]}
                       for k in ("leader", member, "sync", "initialize")]
        delete = [{"request_delete_range": {"key": rows[k]["key"]}} for k in ("leader", member)]
        result = etcd("txn", {"compare": comparisons, "success": delete})
        if result.get("succeeded"):
            print(json.dumps({"fenced": old, "sync": candidate, "revision": result["header"]["revision"]}), flush=True)


if __name__ == "__main__":
    while True:
        try:
            check()
        except Exception as err:
            print("guard abstained:", err, flush=True)
            time.sleep(1)
        time.sleep(.2)
