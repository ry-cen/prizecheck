# Load testing

`scripts/load_test.py` measures how many collectors Prizecheck can serve at once and what runs out first. It builds the images this checkout would deploy, starts them on an isolated Compose project with a synthetic catalog and 500 synthetic collectors, and drives them with k6. It never contacts dev or production.

## Run it

On GitHub, the `Load test` workflow runs when a pull request changes the rig. Once the workflow is on `main`, it can also be started by hand with your own ladder. The results are in the run's summary and its `load-report` artifacts.

Locally, with Docker and four CPUs:

```sh
python3 scripts/load_test.py up
python3 scripts/load_test.py suite --report .scratch/load.jsonl   # about 15 minutes
python3 scripts/load_test.py run --users 20 --top 10      # one step
python3 scripts/load_test.py run --users 1 --route art    # the cost of one route
python3 scripts/load_test.py down
```

On a busy computer, compare `cpu ms/request` and ignore the latencies: other work slows requests but doesn't change the CPU time they use.

## What it models

- The database, API and gateway share CPUs 0 and 1, because production has two. k6 uses CPUs 2 and 3.
- An active collector does one thing every 8 seconds: searches, browses the Catalog, looks through the Collection, opens a Deck, adds cards, checks Trades, or opens the app. New actions arrive on time even when earlier ones are slow.
- The requests behind each page were recorded from the real web app. How often each action happens is an assumption, as are the next two points. One action in 20 opens the app.
- Three browsers in ten start with an empty cache and fetch every image. The rest hold the collector's own cards and the first Catalog page, and half of a search's results.
- 70% of collectors own 300 Editions, 25% own 2,000 and 5% own 10,000. Every step has this mix.

It leaves out Caddy, nginx, Riftbound, sign-in, the network, the web app's retry of a failed image (after 1.5 and 5 seconds), and catalog imports or backups running at the same time.

## Reading a result

The app keeps up with a number of collectors when, in every repeat, under 1% of requests fail and 95% of actions finish within 2 seconds. The workflow runs three repeats on three machines, because one run can be lucky.

Request times cover successful requests only. Failures are listed by route and status; status 0 means no answer within 30 seconds. "Actions never started" means the backlog outgrew the load generator, so the server was far behind.
