import { useEffect, useId, useRef, useState } from "react";
import { SECONDARY } from "../public/controls";
import { followLink } from "../public/publicRoutes";
import { Button } from "../ui/Button";
import {
  alreadyRevoked,
  finishLastChange,
  visibilityText,
  type OwnedPublication,
  type PublicationClient,
} from "./publication";
import { RevokeControl } from "./RevokeControl";

type Props = {
  /** The game's publication commands and addresses. */
  client: PublicationClient;
  token: string;
  /** Why Discover leaves this Deck out even while it is Listed, or null while it doesn't or that isn't known yet. */
  hiddenFromDiscover: string | null;
  onNavigate: (to: string) => void;
  /** A visibility change or a revoke landed: the page reads its snapshot again (a revoked one is gone). */
  onChanged: () => void;
};

type Action = "listed" | "unlisted" | "revoke";

/**
 * The owner bar (#183): only for the signed-in owner of this Published Deck, found by its token among their own
 * publications (GET /api/publications; no public route says who owns a deck). "Your Published Deck · Unlisted · v3",
 * Make Listed or Unlisted, Revoke in two steps, and Open Deck, or "Deck deleted" when its Deck is gone. While Listed
 * but not legal in its Target Format it says it is hidden from Discover. Republish lives on the Deck.
 *
 * Commands use the token routes, which work with or without the Deck. A retry after an unconfirmed answer reuses the
 * same idempotency key, as the Decks index does (#181).
 */
export function OwnerBar({
  client,
  token,
  hiddenFromDiscover,
  onNavigate,
  onChanged,
}: Props) {
  const idBase = useId();
  const [mine, setMine] = useState<OwnedPublication | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef<{ action: Action; key: string } | null>(null);
  const reads = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);

  async function read() {
    const ticket = ++reads.current;
    try {
      const owned = await client.getOwnedPublications();
      if (ticket !== reads.current || !Array.isArray(owned.publications))
        return;
      setMine(
        owned.publications.find((entry) => entry.token === token) ?? null
      );
    } catch {
      // Not signed in any more, or the read failed: show no bar rather than a wrong one.
      if (ticket === reads.current) setMine(null);
    }
  }
  useEffect(() => {
    void read();
    return () => {
      reads.current++;
    };
  }, [token]);

  async function act(action: Action) {
    if (busy || !mine) return;
    setBusy(true);
    setMessage("");
    const previous = pending.current;
    const attempt =
      previous && previous.action === action
        ? previous
        : { action, key: crypto.randomUUID() };
    pending.current = attempt;
    try {
      if (action === "revoke")
        await client.revokePublication(token, { idempotency_key: attempt.key });
      else
        await client.setPublishedDeckVisibility(token, {
          visibility: action,
          idempotency_key: attempt.key,
        });
      pending.current = null;
      if (action !== "revoke") {
        await read();
        setMessage(
          `${mine.title} is ${action === "listed" ? "Listed" : "Unlisted"} now.`
        );
      }
      onChanged();
    } catch (cause) {
      if (cause instanceof client.PublicationError && cause.status < 500) {
        pending.current = null;
        await read();
        onChanged();
        // A revoked link's page is gone, and this bar with it.
        if (alreadyRevoked(client, cause)) return;
        setMessage(
          "This Published Deck changed somewhere else. It's up to date now: try again."
        );
      } else
        setMessage(
          "That change hasn't been confirmed. Press the same button again to finish it safely."
        );
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const found = await finishLastChange(
        client,
        (owned) => owned.token === token
      );
      if (found === "current") {
        await read();
        setMessage("The public page is up to date.");
        heading.current?.focus(); // the button is gone, and had the focus
      }
      onChanged();
    } catch {
      setMessage("That didn't finish. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }

  if (!mine) return null;
  const listed = mine.visibility === "listed";
  const hidden = listed ? hiddenFromDiscover : null;
  const deckHref = mine.deck_id ? client.deckPath(mine.deck_id) : null;
  return (
    <section
      aria-labelledby={`${idBase}-owner`}
      className="box-border flex flex-wrap items-center gap-x-4 gap-y-2 rounded-panel border border-accent-border bg-surface px-4 py-3"
    >
      <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
        <h2
          id={`${idBase}-owner`}
          ref={heading}
          tabIndex={-1}
          className="m-0 text-body font-semibold wrap-anywhere outline-none"
        >
          Your Published Deck · {visibilityText(mine.visibility)} · v
          {mine.version}
        </h2>
        {!deckHref && (
          <p className="m-0 text-meta text-text-muted">Deck deleted</p>
        )}
        {hidden && <p className="m-0 text-meta text-warning">{hidden}</p>}
        {mine.projection_pending && (
          <p className="m-0 text-meta text-warning">
            The last change hasn't reached this page yet.
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {mine.projection_pending && (
          <Button
            aria-disabled={busy || undefined}
            onClick={() => void finish()}
          >
            Finish Change
          </Button>
        )}
        <Button
          aria-disabled={busy || undefined}
          onClick={() => void act(listed ? "unlisted" : "listed")}
        >
          {listed ? "Make Unlisted" : "Make Listed"}
        </Button>
        <RevokeControl
          title={mine.title}
          busy={busy}
          onRevoke={() => void act("revoke")}
        />
        {deckHref && (
          <a
            href={deckHref}
            onClick={followLink(onNavigate)}
            className={SECONDARY}
          >
            Open Deck
          </a>
        )}
      </div>
      <p role="status" className="m-0 basis-full text-meta text-text-muted">
        {message}
      </p>
    </section>
  );
}
