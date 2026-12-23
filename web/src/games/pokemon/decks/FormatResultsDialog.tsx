import type { RefObject } from "react";
import {
  getDeckFormatChecks,
  type FormatCheck,
} from "../format_checks_generated";
import { FormatResultsDialog as ResultsDialog } from "../../../ui/FormatResultsDialog";
import { editionText, type DeckLine } from "./deckListModel";
import { formatLabel, resultFor } from "./targetFormat";

type Source =
  | {
      /** The private Deck whose format-checks read answers another "as of" date. */
      deckId: string;
      resultOn?: never;
    }
  | {
      /** Reads the Target Format's result on another date: the Published Deck page passes the public read for its
       * snapshot (#183). Null means no result for that date. */
      resultOn: (
        asOf: string,
        signal: AbortSignal
      ) => Promise<FormatCheck | null>;
      deckId?: never;
    };

type Props = Source & {
  open: boolean;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  /** The Deck's Target Format and its result as of today, from the last Deck read or command. */
  targetFormat: string;
  today: FormatCheck;
  disclaimer: string;
  /** The Deck List's lines, to name the cards a card-level issue concerns. */
  lines: readonly DeckLine[];
};

/** The Target Format's result (#178) in the shared results dialog, with the rules version it was checked against. */
export function FormatResultsDialog({
  deckId,
  resultOn,
  targetFormat,
  lines,
  ...rest
}: Props) {
  return (
    <ResultsDialog
      {...rest}
      label={formatLabel(targetFormat)}
      names={
        new Map(
          lines.map((line) => [
            line.line.edition_id,
            `${line.line.name} (${editionText(line)})`,
          ])
        )
      }
      readOn={
        resultOn ??
        ((asOf, signal) =>
          getDeckFormatChecks(
            deckId,
            { format: targetFormat, asOf },
            signal
          ).then((checks) => resultFor(checks, targetFormat)))
      }
      readKey={JSON.stringify([deckId, targetFormat])}
      footer={(result) => (
        <p className="m-0 text-caption text-text-subtle">
          Rules version {result.rules_version}
        </p>
      )}
    />
  );
}
