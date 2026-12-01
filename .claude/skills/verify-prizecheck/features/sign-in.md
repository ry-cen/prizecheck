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
- Settings → Sign-ins, or the account sheet on a phone.

## Driving it with npm run verify

Preconditions:

- Doctor reports `browser: ready`.

- **Provider links.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/oauth-sign-in.spec.ts`. Signed out at `/decks`, the page shows `Continue with Google` and `Continue with Discord` links carrying `next`.
- **Destination and failures.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/sign-in-destination.spec.ts web/tests/sign-in-failures.spec.ts`.
- **Manage sign-ins.** `npm run verify -- --suite browser --browser-workers 1 -- web/tests/sign-ins.spec.ts`. The list never offers to remove the last sign-in.
- **Gateway side.** `npm run verify -- --suite auth` runs the `auth/tests` vitest files, including `oauth-fake.test.ts`, `oauth-routes.test.ts` and `oauth-sign-ins.test.ts`.

## Gotchas

- Specs sign in through `signInAsOwner`, `fakeSignIn` or `signInWithButton` in `web/tests/support/sign-in.ts`; a spec that types into a real provider page is wrong, since those hosts are aborted.
- Every test on a stack shares one owner email. Workspace specs reset it with `startAsNewOwner`; a sign-in spec that assumes a fresh account must do the same.
- The gateway rate-limits sign-in starts; the helper clears its limits in the run's database, never in another.
