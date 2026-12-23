import { useFirstReadSettled, useReadOnShow } from "./keptRead";
import { useContext, useEffect, useRef, useState } from "react";
import { SECONDARY } from "../public/controls";
import { ProviderMark, SignInAlert } from "../public/SignIn";
import type { GameId } from "../gameScope";
import { FoldedSection, SettingsFoldContext } from "../settings/FoldedSection";
import {
  clearFailureFromAddress,
  failureInAddress,
  signInMessage,
  type SignInMessage,
} from "../signInMessages";

// Each game's Settings page's Sign-ins section (#207; the Sign-ins page of #156, sign-in decision "Sign-ins page", until
// the Settings page replaced it). It lists every configured provider from GET /auth/methods, so a new provider
// appears with no change here, with the date it was linked or a Connect link, and offers Remove only while more than
// one sign-in is linked. Every failure message comes from the allowlist in signInMessages.ts, naming a provider only
// by its configured display name.

type Provider = { id: string; name: string };
type LinkedSignIn = { provider: string; linkedAt: string };

/**
 * How each game's Settings is returned to: what a Connect link adds to name the game (the gateway's signInsPage,
 * auth/src/signIns.ts), and where a stale session comes back to after signing in again.
 */
const RETURNS: Record<GameId, { connect: string; settings: string }> = {
  pokemon: { connect: "", settings: "/settings" },
  riftbound: {
    connect: "?game=riftbound",
    settings: "/riftbound?settings=sign-ins",
  },
};

export function SignInsSection({
  game,
  email,
  active,
}: {
  game: GameId;
  email: string | null;
  active: boolean;
}) {
  const [providers, setProviders] = useState<Provider[] | null>(null);
  const [linked, setLinked] = useState<LinkedSignIn[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [failure, setFailure] = useState<SignInMessage | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // A failed link returns here with ?error=<code>: read once, shown once, then removed from the address bar.
  const generation = useRef(0);
  const failureRef = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(active);
  shown.current = active;
  const reveal = useContext(SettingsFoldContext)?.reveal;

  async function load(quiet = false) {
    const mine = ++generation.current;
    try {
      const [methods, signIns] = await Promise.all([
        fetch("/auth/methods", { credentials: "same-origin" }),
        fetch("/auth/sign-ins", { credentials: "same-origin" }),
      ]);
      const methodsBody = methods.ok ? await methods.json() : null;
      const signInsBody = signIns.ok ? await signIns.json() : null;
      if (
        !Array.isArray(methodsBody?.providers) ||
        !Array.isArray(signInsBody?.signIns)
      )
        throw new Error("Sign-ins unavailable");
      if (mine !== generation.current) return;
      setProviders(methodsBody.providers as Provider[]);
      setLinked(signInsBody.signIns as LinkedSignIn[]);
      setUnavailable(false);
    } catch {
      if (!quiet && mine === generation.current) setUnavailable(true);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  useFirstReadSettled(providers !== null || unavailable);
  useReadOnShow(active, unavailable, (quiet) => void load(quiet));
  useEffect(() => {
    if (!active || providers === null) return;
    const arrived = failureInAddress();
    if (!arrived) return;
    setFailure(
      signInMessage(
        arrived.code,
        providers.find((provider) => provider.id === arrived.provider)?.name ??
          null,
        "sign-ins"
      )
    );
    clearFailureFromAddress();
    // The failure is shown inside the section, so it opens.
    reveal?.("sign-ins");
  }, [active, providers, reveal]);
  useEffect(() => {
    if (active && failure) failureRef.current?.focus();
  }, [failure]);

  async function remove(provider: Provider) {
    generation.current++;
    setBusy(true);
    setFailure(null);
    setNotice("");
    try {
      const response = await fetch(
        `/auth/unlink/${encodeURIComponent(provider.id)}`,
        { method: "POST", credentials: "same-origin" }
      );
      if (response.ok) {
        setNotice(`${provider.name} sign-in removed.`);
        await load();
        return;
      }
      const body = await response.json().catch(() => null);
      setFailure(
        signInMessage(
          typeof body?.code === "string" ? body.code : "unlink_failed",
          provider.name,
          "sign-ins"
        )
      );
      await load();
    } catch {
      setFailure(signInMessage("unlink_failed", provider.name, "sign-ins"));
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function signInAgain() {
    await fetch("/auth/sign-out", {
      method: "POST",
      credentials: "same-origin",
    }).catch(() => undefined);
    location.assign(
      `/sign-in?next=${encodeURIComponent(RETURNS[game].settings)}`
    );
  }

  const connected = providers
    ?.filter((provider) =>
      linked?.some((item) => item.provider === provider.id)
    )
    .map((provider) => provider.name);
  const summary =
    connected && linked
      ? connected.length
        ? `Connected: ${connected.join(", ")}`
        : "No sign-ins connected"
      : unavailable
        ? "Couldn't load"
        : "Loading…";

  return (
    <FoldedSection
      section="sign-ins"
      title="Sign-Ins"
      summary={summary}
      headingRef={heading}
    >
      <section
        aria-label="Your sign-ins"
        className="flex flex-col gap-4 text-body"
      >
        {email && (
          <p className="m-0 wrap-anywhere">Your account email: {email}</p>
        )}
        {failure && (
          <SignInAlert
            message={failure}
            ref={failureRef}
            action={
              failure.group === "sign-in-again" ? (
                <button
                  type="button"
                  onClick={() => void signInAgain()}
                  className={`${SECONDARY} mt-1 self-start`}
                >
                  Sign In Again
                </button>
              ) : failure.group === "other-account" ? (
                <button
                  type="button"
                  onClick={() => {
                    // The message (and this button) goes, so focus moves to the section's heading, not the page body.
                    if (shown.current) heading.current?.focus();
                    setFailure(null);
                  }}
                  className={`${SECONDARY} mt-1 self-start`}
                >
                  Back to Sign-Ins
                </button>
              ) : null
            }
          />
        )}
        {unavailable && (
          <p role="alert" className="m-0 text-danger">
            Sign-ins are temporarily unavailable. Please retry.
          </p>
        )}
        {providers && linked && (
          <ul className="m-0 flex list-none flex-col rounded-panel border border-border bg-surface p-0">
            {providers.map((provider) => {
              const entry = linked.find(
                (item) => item.provider === provider.id
              );
              return (
                <li
                  key={provider.id}
                  className="box-content flex min-h-tap items-center gap-3 border-b border-border px-4 py-3 last:border-b-0"
                >
                  <ProviderMark provider={provider} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="font-semibold">{provider.name}</span>
                    <span className="text-meta text-text-muted">
                      {entry
                        ? `Connected ${new Date(entry.linkedAt).toLocaleDateString()}`
                        : "Not connected"}
                    </span>
                  </span>
                  {entry ? (
                    linked.length > 1 && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void remove(provider)}
                        aria-label={`Remove ${provider.name}`}
                        className={SECONDARY}
                      >
                        Remove
                      </button>
                    )
                  ) : (
                    <a
                      href={`/auth/link/${encodeURIComponent(provider.id)}${RETURNS[game].connect}`}
                      aria-label={`Connect ${provider.name}`}
                      className={SECONDARY}
                    >
                      Connect
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="m-0 text-meta text-text-muted">
          You can sign in with any connected account. Your last sign-in can't be
          removed.
        </p>
        <p role="status" className="m-0 text-meta text-text-muted">
          {notice}
        </p>
      </section>
    </FoldedSection>
  );
}
