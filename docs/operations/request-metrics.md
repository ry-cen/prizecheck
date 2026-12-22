# Response times and request logs

Two records answer "how fast is the app, and what failed":

| Record                                               | Answers                                                       | Kept                                      |
| ---------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------- |
| **Owner controls**, Status tab, Operational Health   | p50, p95 and p99 of the private API over the last 24 hours    | 14 days (`request_latency_hour`)          |
| Request log lines in the `api` and `auth` containers | Every request: which one was slow, which one failed, and when | Until Docker rotates the container's logs |

p95 is the time 95 of 100 requests were answered within. Watch p95 and p99 rather than a mean, which hides slow requests.

## The request log

Each request the gateway (`auth`) handles writes one JSON line there and, when it goes on to the API (`api`), one there with the same `id`. A few refusals (an unknown `/api/pokemon` address, a bad native sign-in credential) write none.

```json
{"at":"2026-12-21T08:14:28.025Z","service":"gateway","id":"3f0c9a51d2e84b77","route":"GET /api/decks/{deck_id}","status":200,"ms":48.2,"session_ms":3.1,"upstream_ms":44.0}
{"at":"2026-12-21T08:14:28.024+00:00","service":"api","id":"3f0c9a51d2e84b77","route":"GET /api/decks/{deck_id}","status":200,"ms":41.7}
```

- The gateway's `ms` is the whole request. `session_ms` of it looked up the session and `upstream_ms` waited for the API. If `upstream_ms` is much larger than the API's own `ms`, the request queued before the API started on it.
- `error` names the class of an unhandled error. Its traceback is next to it in the API's log.
- `aborted` means the answer was cut off: usually the collector left, sometimes a download broke partway. Status 499 means they left before it started.
- `(gateway)` is a request the gateway answered itself, such as a 401 or 404. `(api)` went to the API, which failed, ran out of time or could not be reached; `request_stats.py` fills in the route from the API's line when there is one. `(no route)` matched nothing in the API.

**No line holds a URL, user, address or header.** Paths can carry capability tokens (Invite Links, Published Decks), so a request is named only by its route template. Keep it that way when adding a field. nginx and Caddy still keep no access log. `/api/health` is left out.

## Reading it

`scripts/request_stats.py` summarises log lines from its standard input. From a checkout on the tailnet:

```sh
logs() { ssh ubuntu@prizecheck-server sudo bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh compose logs --no-color --since "$1" api auth; }

logs 24h | python3 scripts/request_stats.py               # p50, p95 and p99 per route, slowest first
logs 24h | python3 scripts/request_stats.py --errors      # every 5xx
logs 1h  | python3 scripts/request_stats.py --slowest 20  # the 20 slowest requests
logs 24h | python3 scripts/request_stats.py --service api # time inside the API alone
```

To follow one request, search both containers' logs for its `id`.

## The histogram

The API counts each request into a fixed set of time ranges (`BOUNDS_MS` in `api/app/core/ops/request_times.py`) per route and hour. The counts leave through the operational counter's background thread, so a slow database never delays a request; under overload some counts are dropped. A percentile is interpolated within its range, so read it as close, not exact. The log has exact times.

Public routes and the price routes are not in the histogram, because counting them would make an anonymous or budgeted read write to the database. They are in the request log.
