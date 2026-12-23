# Sign in

A collector signs in with Google or Discord from the sign-in screen or from a protected page, and lands on the page they asked for. On the verification stacks the providers are the OAuth fake; requests to real provider hosts are aborted.

## Sub-features

- `signin-links` shows one plain link per configured provider, carrying the protected page as `next`.
- `signin-roundtrip` completes the fake provider round trip and lands signed in.
- `signin-destination` returns to the page that asked for sign-in.
- `signin-failures` shows a cancelled or failed sign-in without leaking its parameters.
- `signin-manage` lists, connects and removes sign-ins in Settings, never the last one.

## How to get to it (user POV)

- Open a protected page such as `/decks` or `/collection` while signed out.
- Open `/sign-in`.
- `Account` menu → `Settings`, then the `Sign-Ins` section, in either game; on a phone, the `Account` dialog.

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`.

- **Provider links.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/oauth-sign-in.spec.ts`. Signed out at `/decks`, the page shows `Continue with Google` and `Continue with Discord` links carrying `next`. It mocks `/auth/methods`, so it proves the links, not which providers the stack offers.
- **Round trip on the real stack.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/oauth-stack.spec.ts`. It checks the providers the stack offers, signs in through the fake consent page and returns to the page asked for.
- **Destination and failures.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/sign-in-destination.spec.ts web/tests/sign-in-failures.spec.ts`. `sign-in-destination.spec.ts` mocks `/auth/**` and mostly covers where an email-code sign-in lands; the return after a provider sign-in is in `oauth-stack.spec.ts`.
- **Manage sign-ins.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/sign-ins.spec.ts web/tests/riftbound-connected-sign-ins.spec.ts`. The list never offers to remove the last sign-in, and a Connect returns to the game it started from.
- **Gateway side.** `npm run verify -- --suite auth` takes no selectors and runs every vitest file in `vitest.config.ts`: the `auth/tests` files (including `oauth-fake.test.ts`, `oauth-routes.test.ts`, `oauth-sign-ins.test.ts`, `oauth-sign-ins-riftbound.test.ts`, `sign-in-removal.test.ts` and `sign-ins-rules.test.ts`) and the `web/src` unit tests it lists. It needs `psql` on the host (see Doctor in [../SKILL.md](../SKILL.md)).

## Gotchas

- Specs sign in through `signInAsOwner`, `fakeSignIn` or `signInWithButton` in `web/tests/support/sign-in.ts`; a spec that types into a real provider page is wrong, since those hosts are aborted.
- Every test on a stack shares one owner email. Workspace specs reset it with `startAsNewOwner`; a sign-in spec that assumes a fresh account must do the same.
- The gateway rate-limits sign-in starts; the helper clears its limits in the run's database, never in another.
