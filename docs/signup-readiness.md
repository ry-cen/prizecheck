# Public signup and email adapters

Signup remains owner-only by default. `SIGNUP_MODE=local-public` enables local rehearsal only with explicit `NODE_ENV=development` or `test` and a loopback `PUBLIC_ORIGIN`; unset environments and nonlocal origins fail closed. No configuration was changed on a running production environment. Sender verification, real recipient delivery, owner walkthrough and production recovery/performance acceptance remain independent proofs.

`SIGNUP_MODE=public` requires `RELEASE_COMMIT` (full forty-character commit) and `SIGNUP_READINESS_FILE` pointing to operator-maintained JSON, readiness proof version 2. On the production host the deploy script supplies both (the running release's commit and a validated copy of `signup/readiness.json` under the install directory) and starts a release as `public` only when the proof is valid for that release; otherwise the release runs owner-only. The steps are in [Opening signup](deployment-oracle.md#opening-signup). Elsewhere, set the variables yourself:

```json
{
  "schemaVersion": 2,
  "releaseCommit": "exact forty-character deployed commit",
  "authorizedByOwner": true,
  "ownerWalkthroughVerified": true,
  "recoveryVerified": true,
  "privacyVerified": true,
  "capacityVerified": true,
  "providerSignInVerified": ["google", "discord"],
  "evidence": "Location of the dated acceptance proofs"
}
```

- `providerSignInVerified` lists the providers whose real sign-in was verified on the production origin. It must contain every configured provider (each provider whose `<PROVIDER>_CLIENT_ID` and `<PROVIDER>_CLIENT_SECRET` are set), so adding a provider means proving it again.
- When `EMAIL_SIGN_IN=on`, the proof must also have `"senderVerified": true` and `"recipientDeliveryVerified": true`, and `MAIL_MODE` must be `http`. With email sign-in off, mail checks are not part of opening signup. Operations mail still needs working delivery, and file or console mail is still refused in production.
- A version 1 proof is rejected. Google brand verification is not a gate.
- `capacityVerified` covers the sign-in limits at fixture scale. The gateway allows at most 10 new provider accounts per trusted client IP and `DAILY_SIGNUP_CAP` (default 100) app-wide per rolling day, and 60 sign-in or link starts per trusted client IP per hour. One IPv4 address, however it is written, or one IPv6 /64 network counts as one client in every one of these limits. The owner panel shows the day's new accounts against the cap and warns at 80%. The gateway takes the client IP from `X-Real-IP` only when the request comes from an address in `TRUSTED_PROXY_IPS`. Otherwise every client behind a reverse proxy shares the proxy's address, and the per-IP limits act app-wide. Confirm the client address reaches the gateway before opening signup. `PUBLIC_ORIGIN` must also be `https` for public signup: the link-start cross-site check relies on Fetch Metadata (`Sec-Fetch-Site`), which browsers send only to secure origins.

This is an explicit operator attestation, not automatic verification of a sender domain or proof that measurements passed. Do not fill it with unverified claims. Missing/invalid attestations or a mismatched release commit prevent gateway startup when `SIGNUP_MODE=public` is set directly; the production deploy script checks the proof first and runs that release owner-only instead. On the production host, the deploy script carries a valid proof forward to the next release while the running release is public, and approving the release counts as renewed acceptance. Otherwise a changed release needs an updated proof, which `signup-apply` applies. Keep it private and review changes before restarting the gateway. No ready production attestation is supplied by this repository.

The concrete HTTP mail adapter requires `MAIL_RELAY_URL`, `MAIL_RELAY_TOKEN` and `MAIL_FROM`. It sends an authenticated POST with a JSON `{from,to,subject,text}` envelope. The relay must accept the email for delivery with a 2xx response; failure, redirects and a five-second timeout reject delivery. Production requires HTTPS and URL credentials are refused. Plain HTTP is restricted to loopback local rehearsals. Response bodies are discarded because they may contain personal information. Logs never include relay tokens, recipients or OTPs. A selected provider can be connected through a small translating relay or by replacing this adapter; arbitrary provider APIs do not necessarily accept this envelope. Console/file modes remain local-only.

The PostgreSQL user-insert trigger creates the collector's inventory owner and Unsorted Storage Leaf within the same statement transaction as Better Auth account creation. A failed Storage Leaf creation rolls back the account, with no delivered session cookie. Returning collectors keep their immutable account ID and existing Unsorted. Owner privileges remain bound through `owner_binding`, never the new collector's email. Existing-account onboarding compatibility remains available at the protected inventory API for pre-trigger accounts.

Local HTTP/PostgreSQL tests create fresh disposable databases and cover public signup, repeat signin, collector denial at owner approval boundary, injected onboarding failure, closed readiness gates, relay acceptance/failure/timeout. They do not claim real email recipient delivery, full desktop/mobile walkthrough, or production launch readiness.
