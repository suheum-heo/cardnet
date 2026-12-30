# Diagnosing the routing pause

The previous 8.468-second gap coincided with a standby controller timing out, the database proxy dropping its only writer and the HTTP proxy dropping all three APIs. The HTTP checks performed a database round trip, so a shared stall turned into three independent removal decisions. That also delayed recovery until the APIs passed checks again.

The HTTP proxy now checks a process-local endpoint. The separate readiness endpoint still verifies the PostgreSQL writer and schema. The database proxy checks Patroni every 300 ms. It tolerates two failed probes, allowing 3.2 seconds for a stalled response. A refused connection or explicit negative role response fails a check immediately. Patroni remains responsible for writer eligibility. The proxy does not promote a standby or accept a replica as a writer.

## Reproduction

Run `python3 ha/probe-test.py` with the HA images installed. It creates an isolated loopback network, substitutes stub addresses and ports in the real proxy configuration, stalls role probes for 8.47 seconds and returns 503 from the shared readiness check. The backend still accepts traffic. The test checks both paths repeatedly and then verifies an explicit primary change.

[Recorded result](../results/ha6/probe-test.txt)

## Limits seen during the full test

At 07:41:21 UTC the generator recorded a 6.334-second completion gap. The HTTP and database proxy logs showed no backend removals during that pause. Kafka reported an election timeout, Patroni reported missed etcd responses and PostgreSQL reported cancellation of a synchronous replication wait after a client deadline. The data does not establish a single physical cause. Do not interpret the probe regression test as a guarantee against shared host or storage stalls.

The first former primary required 46.239 seconds to rejoin after a trial increase to 90-second checkpoints. That failed the 30-second objective. The lab returned to 45-second checkpoints with a 0.55 completion target at approximately minute nine, keeping the shorter autovacuum interval. Subsequent rejoin measurements were 7.782 seconds for the standby and 28.945 seconds for the second former primary. The verifier returns failure for the missed deadline independently of accounting tests. All nodes use the same Docker host and shared archive.

## Compiled trial

The [next 30-minute trial](../results/ha7/report.md) kept the same fault schedule and recorded Linux pressure totals from the guard every two seconds. We moved Go compilation outside restarts, replaced JVM metadata probes with a Go client and bounded broker and database memory. The largest success gap was 2.750 seconds, around 515 seconds into the run, after the first PostgreSQL rejoin. Both primary outages produced gaps of about 2.1 seconds. The two former primaries rejoined in 27.232 and 7.963 seconds. The standby rejoined in 4.924 seconds.

The VM sampler itself fell behind around the largest gap. This is consistent with contention on the shared host. The measurements do not isolate a single cause or rule out a recurrence. The previous database volumes were retained offline. This trial started with fresh volumes and built up a smaller history than the previous run.
