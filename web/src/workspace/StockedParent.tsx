/** Where a Storage Leaf's cards go when it is about to hold a Location. */
export type LocationConversion =
  "move_holdings_to_child" | "create_unsorted_child";

export const CHOOSE_CONVERSION = "Choose where to keep the existing cards.";
export const UNSORTED_COLLISION =
  "The separate Unsorted child needs a unique name. Use another name for the new Location, or move the cards into it.";
export const UNSORTED_IN_USE =
  "The top-level Unsorted Location can only be renamed or moved once it is empty.";

/** Whether a new Location would take the name its separate Unsorted sibling needs. */
export const collidesWithUnsorted = (
  name: string,
  conversion: LocationConversion | null
) =>
  conversion === "create_unsorted_child" &&
  name.trim().toLowerCase() === "unsorted";

/** The two places a stocked parent's cards can go when a Location is created in it. */
export function ConversionChoice({
  parentName,
  newName,
  value,
  disabled,
  onChange,
}: {
  parentName: string;
  newName: string;
  value: LocationConversion | null;
  disabled?: boolean;
  onChange: (conversion: LocationConversion) => void;
}) {
  const option = (conversion: LocationConversion, label: string) => (
    <label className="flex items-start gap-2 text-meta phone:min-h-tap phone:items-center">
      <input
        type="radio"
        name="conversion"
        value={conversion}
        className="m-0 mt-0.5 shrink-0 accent-accent phone:mt-0"
        checked={value === conversion}
        disabled={disabled}
        onChange={() => onChange(conversion)}
      />
      {label}
    </label>
  );
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-3 rounded-panel border border-border p-4">
      <legend className="px-1 text-meta">
        {parentName} contains cards. Where should they go?
      </legend>
      {option(
        "move_holdings_to_child",
        `Move Existing Cards into ${newName.trim() || "the New Location"}`
      )}
      {option(
        "create_unsorted_child",
        "Create a Separate Unsorted Child for Existing Cards"
      )}
    </fieldset>
  );
}

/** What moving a Location into a stocked one does to the cards already there. */
export function StockedMoveWarning({
  parentName,
  copies,
}: {
  parentName: string;
  copies: string;
}) {
  return (
    <p className="m-0 rounded-panel border border-accent-border bg-accent-wash p-3 text-warning">
      {parentName} holds {copies}. They move into a new Unsorted child inside
      it, so every card stays in a storage location.
    </p>
  );
}
