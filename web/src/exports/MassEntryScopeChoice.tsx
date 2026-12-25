import { useId } from "react";

export type MassEntryScope = "not_owned" | "deck_list";

const RADIO_ROW =
  "flex min-h-control cursor-pointer items-center gap-2 text-body text-text phone:min-h-tap";

/** Which copies of a Deck List the deck builder's export sends to TCGplayer: the ones the Deck still needs, or all. */
export function MassEntryScopeChoice({
  scope,
  onScope,
  notOwned,
  total,
}: {
  scope: MassEntryScope;
  onScope: (scope: MassEntryScope) => void;
  /** The copies the Deck needs under the Want List counting setting, or null while the page doesn't know them. */
  notOwned: string | null;
  total: string;
}) {
  const idBase = useId();
  return (
    <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
      <legend className="mb-1 p-0 text-meta font-medium text-text-muted">
        Send to TCGplayer
      </legend>
      <label className={RADIO_ROW}>
        <input
          type="radio"
          name={`${idBase}-scope`}
          className="m-0 size-4 accent-accent"
          disabled={notOwned === null}
          checked={scope === "not_owned"}
          onChange={() => onScope("not_owned")}
        />
        Cards You Don't Own{notOwned === null ? "" : ` (${notOwned})`}
      </label>
      <label className={RADIO_ROW}>
        <input
          type="radio"
          name={`${idBase}-scope`}
          className="m-0 size-4 accent-accent"
          checked={scope === "deck_list"}
          onChange={() => onScope("deck_list")}
        />
        The Whole Deck List ({total})
      </label>
    </fieldset>
  );
}

/** In place of the not-owned export while its count is unknown. */
export const WaitForCount = () => (
  <p role="status">
    Wait for this Deck's missing count before exporting cards.
  </p>
);
