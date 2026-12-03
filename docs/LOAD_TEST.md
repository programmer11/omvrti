# Load test: 100-user target

The spec asks for a mobile app "supporting up to 100 users" (R1). This page records how that was
tested and the results.

**Result: passed at 100 users and at 200 users**, with no lost, duplicated or leaked data, no errors
and no failed jobs, on a 2014 laptop.

## How to run it

```bash
npm run dev:api                       # terminal 1
npm run loadtest                      # terminal 2: 100 users
npm run loadtest -- --users=200       # more users
npm run loadtest -- --keep            # keep the test users afterwards, to inspect them
```

The script is [`apps/api/src/scripts/loadtest.ts`](../apps/api/src/scripts/loadtest.ts). It uses only
the public HTTP API, the same calls the app makes. Its steps:
1. Registers N users. Each connects 6 signals in demo mode, plus Siri with a real capture token.
2. Sends a burst, mixed across users in random order:
   - 5 test events per user;
   - 5 voice captures per user;
   - 2 **retried** voice captures per user, reusing a `clientId`. Each must be stored only once.
3. Waits for the ingestion queue to empty, then checks every user's feed.
4. Measures:
   - capture → visible-in-feed time, for 20 users;
   - feed reads with every user loading the feed 10 times, concurrently.

HTTP concurrency is 50 requests in flight. Test users are named `loadtest.<run>.<n>@omvrti.dev` and
are deleted at the end, along with their data.

## Results (2026-12-03)

**Machine:**
- MacBook Pro with an Intel Core i7-4870HQ (4 cores / 8 threads, 2014) and 16 GB RAM, on macOS 12.
- Node 22 and PostgreSQL 18 (Postgres.app), all on the same laptop.
- One API process in dev mode (`tsx watch`, debug logging and tracing on).

### Correctness

| Check | 100 users | 200 users |
|---|---|---|
| Every user has exactly the expected 10 items | ✅ | ✅ |
| No user sees another user's items | ✅ 0 leaks | ✅ 0 leaks |
| Retried captures (same `clientId`) stored once | ✅ 200 retries deduplicated | ✅ 400 retries deduplicated |
| Failed ingestion jobs | ✅ 0 | ✅ 0 |
| HTTP errors | ✅ 0 | ✅ 0 |

### Latency (p50 / p95)

| Step | 100 users | 200 users |
|---|---|---|
| Connect a signal | 137 / 233 ms | 65 / 133 ms |
| Test event accepted | 69 / 118 ms | 103 / 219 ms |
| Voice capture accepted | 95 / 162 ms | 154 / 306 ms |
| Feed read | 40 / 66 ms | 33 / 49 ms |
| Capture → visible in feed (API) | 6 / 49 ms | 7 / 47 ms |
| Register (all users at once) | 1.95 / 9.3 s | 2.5 / 19 s |

### Throughput

| | 100 users | 200 users |
|---|---|---|
| Event burst | 1,200 requests accepted in 2.2 s (554 req/s); queue empty after 4.3 s | 2,400 requests in 6.7 s (357 req/s); queue empty after 9.7 s |
| Feed reads | 1,000 in 0.9 s (1,161 req/s) | 2,000 in 1.5 s (1,358 req/s) |

The feed in the app polls every 4 seconds. In normal use, a captured item therefore appears within
about 4 seconds; the server side takes milliseconds.

## Findings

- **Simultaneous sign-ups are slow.** When 50 users register at the same moment, p95 is 9 s at 100 users
  and 19 s at 200. Password hashing (`bcryptjs`, cost 10) runs in JavaScript on the API's single main
  thread, so concurrent sign-ups wait for each other and briefly slow other requests. Real users don't
  all sign up at once, so this doesn't block the 100-user target. The fix, if needed, is a native
  hashing library (`bcrypt` or `argon2`), which works off the main thread.
- **Everything else stays fast at 2× the target.** Capture, connect and feed latencies remain well under
  a second, and the queue clears a 2,400-event burst in under 10 seconds.

## Not covered by this test

- **100 live mail connections.** Apple Mail / Gmail keeps one open mail connection per connected user.
  The test uses demo mode because it can't create 100 real mailboxes.
- **Live provider webhooks** (Slack, Microsoft Graph, Google). The test exercises the same queue and
  pipeline through test events, not the providers' own delivery.
- **A production setup:** a separate database server, a production build, logging at `info`, and
  several API processes. The in-process queue limits the API to one process, as recorded in
  [DECISIONS_AND_LIMITATIONS.md](DECISIONS_AND_LIMITATIONS.md).
- **The mobile app under load.** Only the API was measured.
