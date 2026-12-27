import { useCallback, useEffect, useRef, useState } from "react";
import type { FormatCheck } from "../format_checks_generated";
import type { PublicationRead } from "../../../publications/publication";
import { getPublication, PublicationError } from "../publications_generated";
import { formatLabel, issueCount, type TargetFormat } from "./targetFormat";

/**
 * Why Publish (and Republish) is disabled (#181, ADR 0011), or null when the Deck may publish: publishing needs a
 * legal result in the Deck's Target Format. "Publish needs a legal Standard deck: 2 issues".
 */
export function publishBlock(
  target: TargetFormat,
  result: FormatCheck | null
): string | null {
  const format = formatLabel(target);
  if (!result) return `Publish waits for the ${format} result.`;
  if (result.status === "legal") return null;
  if (result.issues.length)
    return `Publish needs a legal ${format} deck: ${issueCount(result)}`;
  return result.status === "unknown"
    ? `Publish needs a legal ${format} deck: the result is unknown`
    : `Publish needs a legal ${format} deck`;
}

/** A read that didn't answer: gone when the Deck no longer exists. */
export type PublicationReload = PublicationRead | { kind: "gone" };

/**
 * The Deck's publication (GET /api/decks/{id}/publication): whether it is published, and its title, visibility and
 * version. The deck builder reads it once, so Publish knows whether it publishes or manages a publication, and the
 * Publish dialog reads it again after each command. `reload` gives what this read found, while `read` keeps the last
 * good answer when one fails.
 */
export function usePublication(deckId: string) {
  const [read, setRead] = useState<PublicationRead>({ kind: "loading" });
  const ticket = useRef(0);
  const reload = useCallback(async (): Promise<PublicationReload> => {
    // A new Deck that doesn't exist yet (#874) has no publication to read.
    if (!deckId) return { kind: "loading" };
    const mine = ++ticket.current;
    try {
      const status = await getPublication(deckId);
      const found: PublicationRead = { kind: "ready", status };
      if (mine === ticket.current) setRead(found);
      return found;
    } catch (cause) {
      if (mine === ticket.current)
        setRead((previous) =>
          previous.kind === "ready" ? previous : { kind: "failed" }
        );
      return cause instanceof PublicationError && cause.status === 404
        ? { kind: "gone" }
        : { kind: "failed" };
    }
  }, [deckId]);
  useEffect(() => {
    void reload();
    return () => {
      ticket.current++;
    };
  }, [reload]);
  return { read, reload };
}
