# Serve stored card images from nginx

**Status:** proposed, waiting for the owner. Issue [#930](https://github.com/ry-cen/prizecheck/issues/930).

## Recommendation

Let nginx keep a copy of each card image the first time a collector asks for it, and answer later requests itself. Addresses stay the same. Signed links are not needed.

A stored image costs about 36 ms of CPU today: 22 in the database, 11 in the API and 3 in the gateway ([load test](https://github.com/ry-cen/prizecheck/pull/928)). A copy served by nginx cost about 0.02 ms in a small local test. The machines differ, and that test left out Caddy and the network, so read it as "well under 1 ms".

The change is mostly one block in `deploy/docker/nginx.conf`. It needs no migration, host file, new mount or web app change.

This alone does not reach 100 collectors. If card images cost almost nothing, the CPU runs out at roughly 45 collectors instead of about 30 (inferred from CPU shares at 20). #931 and #932 have to supply the rest.

## Are stored images already public?

**Yes.** Anyone who has the public address of a stored image can load it without signing in.

- `GET /api/public/art/{printing_ref}/{size}` takes no user (`api/app/games/pokemon/art/route.py:64-68`), and the gateway skips the session for every `/api/public/` path (`auth/src/server.ts:770`, `:792-798`).
- Storing an image, small or large, also writes the pointer file that the public address reads (`api/app/core/art/store.py:409`). So this covers every stored image, not only cards in Published Decks. The exceptions are TCGplayer copies while `ART_TCGPLAYER_SOURCE` is `off`, and images stored before #439 on a host where `scripts/art_store.py pointers` has not run. Whether it ran on production was not checked.
- The public address contains a random 48-character reference (`migrations/021_edition_metadata.sql:4-10`). Signed-out visitors receive references only for cards in Published Decks, so they cannot list the rest.

The signed-in address, `/api/art/{printing_id}/{size}`, still requires a session. [ADR 0024](../../adr/0024-store-tcgplayer-art-copies.md) says that `/api/art` "answers signed-out requests", but the code added a separate public address instead.

## Decisions for the owner

1. **May `/api/art` answer signed-out requests for images nginx already holds?** Recommended: yes. The same images are already public, and ADR 0024 already accepted it. An address needs a random card ID and the right version, so nobody can list the images. An image nginx does not hold still requires sign-in.
2. **May we stop counting image views?** Recommended: yes. nginx cannot update `art_hit`, so its counts would become wrong. No code reads them, and ADR 0024 dropped the job they were for. Stop writing them now and leave the table in place.
3. **May the copies live in memory and start empty after each deploy?** Recommended: yes, up to 512 MB. That holds roughly 22,000 small images, about the whole catalog (inferred from production's 27 MB for 884 images in October). Until the copies refill, each image's first request costs what it does today. If the load test shows that this hurts, move them to disk, which needs a new mount and a host file update.

## How it works

1. The browser asks for `/api/art/{id}/small?v={version}`, as now.
2. If nginx holds that exact address, it answers. The gateway, API and database do nothing.
3. Otherwise the request takes today's path: session check, API, database, and a fetch from TCGdex if the image was never stored.
4. nginx keeps the answer for one day, but only if the address has exactly the expected form and the API marked the answer `immutable`. The API does that only when the version is current.

| Case                                    | What happens                                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Image not stored yet, or a failed fetch | Today's path. nginx never keeps a 401, 404 or 503, so the web app's retries work as before.                |
| Linked fallback art (302)               | nginx keeps the redirect too. The browser still loads the picture from TCGplayer.                          |
| Sharper large image, or a new source    | The version changes, so the address changes and nginx asks the API.                                       |
| A sharper image whose fetch failed      | The API's next try can wait up to a day, because nginx answers in the meantime. This is why copies last one day. |
| TCGplayer takedown                      | One new last step after the purge: `prizecheck-deploy.sh compose restart web`, which empties the copies.   |
| Scanner page                            | No change. Images stay on our origin and keep their `Cross-Origin-Resource-Policy` header.                 |
| Riftbound | No change. Its pictures are links to TCGplayer on a separate address, `/api/riftbound/art/…` (#935). Each one still costs a request to its API, but the browser keeps the link for a day. |

**Hotlinking.** `Cross-Origin-Resource-Policy: same-origin` stops browsers from showing our images on other sites. A direct link works, as public addresses do now.

**Rate limits.** Requests that miss keep the API's limit of 64 at once. Copies get no limit, like the app's scripts and scanner models, which nginx also serves without one. The public address keeps its 600 a minute per visitor.

**Licensing.** ADR 0019 and 0024 stand: the same images come from the same origin with the same off switch.

## What changes for collectors

Images load faster and stop failing under load. Nothing is downloaded again at rollout, because addresses and the browser's one-year caching do not change. A collector whose session has expired may still see card pictures.

## Alternatives

| Option                                              | CPU per image                     | Why not                                                                                                                                                                             |
| --------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Signed-in pages use the public address from disk | About 0.02 ms (measured)          | Every page's address changes, so browsers download every image again. nginx cannot read the pointer files, so the store needs a second layout. The image folder is private to the API (mode 700), so each host needs a new mount and permissions. Its advantage is that files survive a deploy. |
| (b) nginx keeps copies, same addresses              | About 0.02 ms (measured)          | **Recommended.**                                                                                                                                                                    |
| (c) Signed links that expire                        | About 0.02 ms (inferred)          | It protects images that are already public. Changing links defeat browser caching, and it needs (a)'s disk access plus a shared key.                                                 |
| (d) A cheaper Python route                          | Perhaps 10 to 20 ms (inferred)    | Reusing connections roughly halved the database part in a trial (#931). The session check and two services remain on every image.                                                   |

## Risks and rollback

- **A wrong image could be kept.** Copies are keyed by the full address, version included, and limited to the exact address form. That also stops a crafted address from storing old bytes under a new version.
- **A busy moment right after a deploy.** Capacity starts near today's and rises as copies refill. Deploy at quiet times.
- **Memory.** The copies use up to 512 MB on the host. Check free memory on production and dev first.
- **Rollback.** Deploy the previous release. No data or address changes, so nothing needs undoing.

## Testing

A throwaway nginx 1.28.2 container with a stand-in API confirmed the rules above: current versions and redirects are kept, and 401, 503, stale and malformed requests are not. Three runs of 3,000 requests cost 21 to 23 µs each, against 18 µs for a plain file.

The pull request adds the same checks against the real `nginx.conf`, and checks that a signed-out request gets 401 for an image nginx does not hold.

The load test needs two changes first. It skips nginx, and it asks for images without a version, which nginx would never keep. It passes when all three machines show:

- no failed card images at 40 collectors with copies in place, which is #930's finish line
- under 1 ms of CPU per kept image across nginx, gateway, API and database
- at 20 collectors with no copies, as after a deploy, under 1% of requests failed and 95% of actions within 2 seconds, as today

Report the share of images nginx answered beside each result. The new collector limit is recorded, not a pass mark, because #931 and #932 also set it.

## Pull requests

1. **Load test:** send requests through nginx, use real image versions, and add the "just after a deploy" step. It follows #928.
2. **nginx keeps card images:** the nginx block, its tests, the takedown step in the launch checklist and both env examples, and amendments to ADR 0020 and 0024.
3. **Stop counting image views:** remove the `art_hit` writes and their tests.
4. **Only if the after-deploy step fails:** keep the copies on disk.
