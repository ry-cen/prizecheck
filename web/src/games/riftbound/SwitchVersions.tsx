import { useCallback } from "react";
import { swapChanges } from "../../deckListSwap";
import { Button } from "../../ui/Button";
import { CompleteDeckWay, WAY_ITEM, WAY_LIST } from "../../ui/CompleteDeck";
import type { DeckDetail, DeckWants, OwnedVersion, WantLine } from "./decks";
import type { VersionSwitch } from "./deckEdits";
import { quantity } from "./quantity";
import { useRead } from "./read";

/** A version as its line names it: its set, number and finish, after its own name when that differs ("(Overnumbered)"). */
const versionText = (line: WantLine, version: OwnedVersion) =>
  version.name === line.name
    ? version.place
    : `${version.name}, ${version.place}`;

function switchTo(
  listRevision: number,
  line: WantLine,
  version: OwnedVersion
): VersionSwitch {
  const { changes, moves } = swapChanges(
    { edition_id: line.editionId, quantity: line.quantity },
    {
      edition_id: version.editionId,
      count: version.count,
      listed: version.listed,
    }
  );
  return {
    listRevision,
    changes: changes.map((change) => ({
      editionId: change.edition_id,
      quantity: quantity(BigInt(change.quantity)),
    })),
    ...(moves.length ? { moves } : {}),
    message: `Switched ${version.count} ${line.name} to ${versionText(line, version)}.`,
  };
}

/**
 * The Complete Deck panel's way to finish a Deck with versions of its cards the collector already has (#952): the Deck's
 * Want List lines that have any, each version with its Switch. Read while the panel is open; nothing shows when there is
 * no version to switch to.
 */
export function SwitchVersions({
  wants,
  detail,
  active,
  disabled,
  onSwitch,
}: {
  wants: DeckWants;
  detail: DeckDetail;
  /** The panel is open on a Deck that needs copies. */
  active: boolean;
  /** The Deck List can't take a switch now. */
  disabled: boolean;
  onSwitch: (offer: VersionSwitch) => void;
}) {
  const deckId = detail.location.id;
  const read = useRead(
    JSON.stringify([
      "riftbound",
      wants.owner,
      "complete-deck-versions",
      deckId,
      detail.listRevision,
      detail.ownerRevision,
    ]),
    useCallback((signal) => wants.wantList(deckId, signal), [wants, deckId]),
    active
  );
  if (!active && !read.value) return null;
  if (read.failed)
    return (
      <div className="flex flex-wrap items-center gap-3 py-2">
        <p role="status" className="m-0 text-body text-text-muted">
          The versions you own couldn't be loaded.
        </p>
        <Button onClick={read.retry}>Retry</Button>
      </div>
    );
  if (read.value === undefined)
    return (
      <p role="status" className="m-0 py-2 text-body text-text-muted">
        Loading the versions you own…
      </p>
    );
  const section = read.value?.sections.find((each) => each.deckId === deckId);
  const lines = section?.lines.filter((line) => line.versions.length) ?? [];
  if (!section || !lines.length) return null;
  return (
    <CompleteDeckWay
      title="Switch to a Version You Own"
      // The best version of each: the API never offers the same copies to two lines as their best.
      count={lines.reduce(
        (total, line) => total + BigInt(line.versions[0].count),
        0n
      )}
      summary="The same card, in a version you already have"
    >
      <ul aria-label="Cards to switch" className={WAY_LIST}>
        {lines.map((line) => (
          <li key={line.editionId} className={WAY_ITEM}>
            <span className="min-w-0 wrap-anywhere">
              <span className="tabular-nums">{line.need}×</span> {line.name}
              <span className="block text-meta text-text-muted">
                {line.place}
              </span>
            </span>
            <ul
              aria-label={`Versions of ${line.name}, ${line.place}, you own`}
              className="m-0 flex basis-full list-none flex-col gap-2 p-0"
            >
              {line.versions.map((version) => (
                <li
                  key={version.editionId}
                  className="flex min-w-0 items-center justify-between gap-3"
                >
                  <span className="min-w-0 text-meta wrap-anywhere">
                    <span className="tabular-nums">{version.count}×</span>{" "}
                    {versionText(line, version)}
                  </span>
                  <Button
                    className="shrink-0"
                    aria-label={`Switch ${version.count} ${line.name}, ${line.place}, to ${versionText(line, version)}`}
                    aria-disabled={disabled || undefined}
                    onClick={() => {
                      if (!disabled)
                        onSwitch(switchTo(section.listRevision, line, version));
                    }}
                  >
                    Switch
                  </Button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </CompleteDeckWay>
  );
}
