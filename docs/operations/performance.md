# Load testing

`scripts/load_test.py` measures how many collectors Prizecheck can serve at once and what runs out first. It builds the images this checkout would deploy, starts them behind the deployed `nginx.conf` on an isolated Compose project with a synthetic catalog and 500 synthetic collectors, and drives them with k6. It never contacts dev or production.

## Run it

On GitHub, the `Load test` workflow runs when a pull request changes the rig or `nginx.conf`. Once the workflow is on `main`, it can also be started by hand with your own ladder. The results are in the run's summary and its `load-report` artifacts.

Locally, with Docker and four CPUs:

```sh
python3 scripts/load_test.py up
python3 scripts/load_test.py suite --report .scratch/load.jsonl   # about 20 minutes
python3 scripts/load_test.py run --users 20 --top 10      # one step
python3 scripts/load_test.py run --users 1 --route art    # the cost of one route
python3 scripts/load_test.py down
```

`suite` starts with 20 collectors just after a deploy, when nginx holds no card images. It then asks for every image once, so the steps after it show the app with nginx holding them all. If nginx answered no image itself in the first step, `suite` says so and skips that.

On a busy computer, compare `cpu ms/request` and ignore the latencies: other work slows requests but doesn't change the CPU time they use.

## Compare two commits, route by route

`routes` answers a different question: did a change make each route faster, and does it still answer the same? It covers both games. It starts two copies of the app, side A from one commit and side B from another, on the same database and the same two CPUs. It then sends both the same requests from the same collectors.

On GitHub, start the `Load test` workflow with `base`, and `head` if it isn't the branch you start it from. Ten shards run on three machines each, and the run's summary has one table for all of them.

```sh
gh workflow run load-test.yml --ref <branch> -f base=dev -f head=<branch>
```

Locally:

```sh
python3 scripts/load_test.py up --base origin/dev                       # side B is the files here; or name a --head
python3 scripts/load_test.py routes --only 'decks' --report .scratch/routes.jsonl
python3 scripts/load_test.py routes --only 'decks' --check              # compare the answers instead
python3 scripts/load_test.py report .scratch/routes.jsonl               # merges files from several machines
python3 scripts/load_test.py down
```

- **Load.** Two collectors send at once, each waiting for its answer. Each route is measured in an even number of rounds, A then B, then B then A, after both sides have answered the same requests once. Format results are saved in the shared database under a hash of the code that made them. When that code differs, each side also plays the flow once, unmeasured, before each of its rounds, or it would start by replacing what the other side saved. A round is 20 to 100 requests, always in whole twenties, so each has the same mix of small, medium and large collectors. One in twenty owns 10,000 Editions; the report also shows those alone, because p95 can miss them. p95 takes each request's median over the rounds first; raw p95 is over every request.
- **Writes** come in flows that put everything back, such as add and undo. Every step with a route name is measured by itself. All the collectors of a round take one step before any takes the next, so its CPU can be told apart.
- **CPU** is read from each container's cgroup before and after a round. The API counts its requests in the database later, in order, and that work belongs to the route that caused it. So after each round the driver sends the API one more request and waits until that one is counted. That request is part of the CPU shown on both sides, which can shift a change slightly. If the wait takes over 5 seconds, the route shows no change and the run fails.
- **Errors.** A wrong status is counted and left out of the times, and its route then shows no change: the two sides no longer did the same work. The command fails if there was one, if an answer differed, or if a route was not measured or compared in full. The report names what is missing.
- **Noise.** Compare a commit with itself to see how much a route moves by chance: `up --base HEAD`. "p50 by machine" and "p50 by round" show the range within a run. CPU per request moves less than times do.
- **Answers.** `--check` sends every read, filter, sort, page and refusal to both sides, as small, medium, large and empty collectors. It compares status, content type, `Location`, `Cache-Control`, `Content-Disposition` and the body byte for byte, apart from two things that change with every answer: the random ids in `need_groups`, which are numbered in order instead, and the digits of a Format check's `computed_at`. Every read must also succeed for the collectors who own something, so two sides that fail alike don't pass.

Both sides use a database migrated by the head, so the base must be able to run on it. The report says when the migrations differ. `scripts/load/flows.py` lists the requests, and the report ends with the routes left out and why. When you add a route that a screen uses, add it there.

## What the ladder models

- nginx, the gateway, the API and the database share CPUs 0 and 1, because production has two. k6 uses CPUs 2 and 3.
- An active collector does one thing every 8 seconds: searches, browses the Catalog, looks through the Collection, opens a Deck, adds cards, checks Trades, or opens the app. New actions arrive on time even when earlier ones are slow.
- The requests behind each page were recorded from the real web app. How often each action happens is an assumption, as are the next two points. One action in 20 opens the app.
- Three browsers in ten start with an empty cache. They fetch every image when they open the app, search, browse or open a Deck. The rest hold the collector's own cards and the first Catalog page, and half of a search's results. Collection, add and Trades actions fetch no images for anyone, because opening the app already loaded those cards.
- 70% of collectors own 300 Editions, 25% own 2,000 and 5% own 10,000. Every step has this mix.

It leaves out Caddy, Riftbound, sign-in, the network, the web app's retry of a failed image (after 1.5 and 5 seconds), and catalog imports or backups running at the same time.

## Reading a result

The app keeps up with a number of collectors when, in every repeat, under 1% of requests fail and 95% of actions finish within 2 seconds. The workflow runs three repeats on three machines, because one run can be lucky.

An action is timed until its last request finishes, except opening the app, which counts until the first page of cards is on screen. The whole open, with all its images, is a separate column and not part of the pass mark. Action times include actions with a failed request, which can end early, so they flatter a step with many failures.

"Card images answered by nginx" counts the ones nginx had a copy of, which never reached the gateway. It comes from a log that `load_test.py` adds to its copy of `nginx.conf`; the deployed one logs nothing.

Request times cover successful requests only. Failures are listed by route and status; status 0 means no answer within 30 seconds. "Actions never started" means the backlog outgrew the load generator, so the server was far behind.

## Results, 2026-12-22

[Workflow run 50951631571](https://github.com/ry-cen/prizecheck/actions/runs/50951631571), commit `9ea2404a`, three `ubuntu-24.04-arm` machines, 90 seconds a step. This run went straight to the gateway, without nginx, sometimes asked for the same image twice at once, and gave the database 64 MB of shared memory. Later runs give it 1 GB, as `compose.deploy.yml` now does, so their failures at 30 and 40 aren't directly comparable. Each cell is the range across the three.

| Active collectors | Requests failed | Actions, p95  | Opening the app, p95 | CPU used, of 2 cores |
| ----------------- | --------------- | ------------- | -------------------- | -------------------- |
| 5                 | 0%              | 0.5 s         | 1.1 to 2.0 s         | 0.4                  |
| 10                | 0%              | 0.5 to 0.7 s  | 1.8 to 2.5 s         | 0.7 to 0.8           |
| 15                | 0%              | 0.5 to 0.8 s  | 2.3 to 2.7 s         | 1.0 to 1.1           |
| 20                | 0%              | 0.7 to 1.3 s  | 2.6 to 3.1 s         | 1.3 to 1.4           |
| 30                | 0 to 2.9%       | 1.7 to 7.7 s  | 3.5 to 14.1 s        | 1.8 to 2.0           |
| 40                | 18 to 29%       | 9.7 to 12.6 s | 13.6 to 21.1 s       | 2.0                  |

**The app keeps up with 20 active collectors on all three machines.** At 30, one machine only just passes and two don't. At 40 none do. The app opens 3 to 23 times a step, so treat its p95 as rough, above all at 5 and 10.

These are the runner's CPUs. Production's have not been compared with them directly, so its limit may differ.

## What runs out first

Both CPU cores are fully used from about 30 collectors, mostly by the database. Database connections, sampled once a second, reached 64 of 100. Memory use was not measured. The shares below are of the CPU used at 20 collectors, estimated as each route's cost on its own times how often it was called. The 15 routes costed this way add up to 96 to 103% of what was measured; the rest were called too rarely to matter.

1. **Card images: 36 to 39%.** Each is cheap, about 36 ms of CPU across all three services, but there are many. Opening the app with an empty cache asks for 54. Every image goes through a session lookup, an API request, the database and a write to `art_hit`. The API also admits only 64 image requests at once (`MAX_ADMITTED`) and answers the rest with 503, which is most of the failures at 40. (#930)
2. **Catalog browse and search: 35 to 38%.** One browse uses about 0.5 seconds of database CPU and one search about 0.25, against 0.02 for a simple route. Browse is also the slowest request under load. (#932)
3. **New database connections, a cost inside every API request.** The API opens a new connection for each piece of work. On a developer's Mac, a new connection cost 2.6 ms of database CPU against 0.14 ms for a reused one. A throwaway connection pool there cut database CPU for a card image from 10.2 to 5.4 ms and for Loans from 9.3 to 4.5 ms, one request at a time. The Mac is about twice as fast as the runner, so compare the proportions, not the times. (#931)
4. **Shared memory in the database.** On two machines at 30 collectors, and on all three at 40, Catalog browse and search returned 500 with `could not resize shared memory segment`, the error production logged on 2026-12-13. These runs used Docker's 64 MB default. #933 raised it.
