import type { DeckCostSettled } from "./useDeckCost";

const plural = (count: string, word: string) =>
  `${count} ${word}${count === "1" ? "" : "s"}`;

// Renders a settled cost, or "Checking prices…" while it is null; it never fetches and never sums rows.
export function CostSection({ settled }: { settled: DeckCostSettled }) {
  let content;
  let status = "checking";
  const unavailable = () => "Price unavailable";
  if (!settled) content = <p>Checking prices…</p>;
  else if (settled.kind === "unavailable") {
    status = "incomplete";
    content = <p>{unavailable()}</p>;
  } else {
    const { cost } = settled;
    status = cost.status;
    const total = cost.total_copies ?? "0";
    if (cost.status === "empty")
      content = (
        <p>
          <strong>{cost.display_amount}</strong> · No cards
        </p>
      );
    else if (cost.status === "incomplete") content = <p>{unavailable()}</p>;
    else if (cost.status === "no_quotes") content = <p>No prices yet</p>;
    else {
      const unpriced = (
        BigInt(total) - BigInt(cost.priced_copies ?? "0")
      ).toString();
      content = (
        <p>
          <strong>{cost.display_amount}</strong> · {cost.priced_copies}/{total}{" "}
          cards priced
          {unpriced !== "0" && (
            <>
              {" "}
              · Incomplete subtotal: {plural(unpriced, "card")} without a price
            </>
          )}
        </p>
      );
    }
  }
  return (
    <section
      aria-label="Estimated Deck Cost"
      className="deck-cost"
      data-cost-status={status}
    >
      <h2>Estimated Deck Cost</h2>
      {content}
      <p>Excludes shipping and taxes.</p>
    </section>
  );
}
