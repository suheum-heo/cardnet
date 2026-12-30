"""Record pressure totals in the Docker VM without starting repeated probes."""
import json
import time
from pathlib import Path

start = time.monotonic()
prior = start
while time.monotonic() - start < 1815:
    now = time.monotonic()
    row = {"ts": round(time.time(), 3), "interval": round(now-prior, 3)}
    for kind in ("cpu", "io", "memory"):
        for line in Path("/proc/pressure", kind).read_text().splitlines():
            fields = line.split()
            row[kind + "_" + fields[0]] = int(fields[-1].split("=")[1])
    print(json.dumps(row), flush=True)
    prior = now
    time.sleep(2)
