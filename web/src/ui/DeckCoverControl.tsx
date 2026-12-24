import { Button } from "./Button";

export type DeckCoverControlProps = {
  /** The collector picked this card as the Deck's cover. */
  isCover: boolean;
  busy: boolean;
  message: string;
  onToggle: () => void;
};

/** Set as Cover or Remove as Cover (#291) in a copy's sheet, in both games: the card that leads the Deck's tile on My
 * Decks, with what came of the last press (`useDeckCover`). */
export function DeckCoverControl({
  isCover,
  busy,
  message,
  onToggle,
}: DeckCoverControlProps) {
  return (
    <div className="flex flex-col gap-1">
      {isCover && (
        <p className="m-0 text-meta text-text-muted">
          This is the Deck's cover on My Decks.
        </p>
      )}
      <Button
        className="self-start"
        aria-disabled={busy || undefined}
        onClick={onToggle}
      >
        {isCover ? "Remove as Cover" : "Set as Cover"}
      </Button>
      <p role="status" className="m-0 text-meta text-text-muted">
        {message}
      </p>
    </div>
  );
}
