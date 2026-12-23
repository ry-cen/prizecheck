import { STANDING_TONES, STANDING_WORDS, type Standing } from "./formatResult";
import { Pill } from "./Pill";

/** A card's standing in each of its game's Formats: a Pill for a known one, and one line that names the unknown ones,
 * without internal reasons. */
export function FormatStandings<Format extends string>({
  formats,
  standing,
  labelledBy,
}: {
  formats: readonly { value: Format; label: string }[];
  standing: Record<Format, { status: Standing }>;
  labelledBy: string;
}) {
  const known = formats.filter(
    ({ value }) => standing[value].status !== "unknown"
  );
  const unknown = formats.filter(
    ({ value }) => standing[value].status === "unknown"
  );
  return (
    <>
      {known.length > 0 && (
        <ul
          aria-labelledby={labelledBy}
          className="m-0 flex list-none flex-wrap gap-1.5 p-0"
        >
          {known.map(({ value, label }) => {
            const { status } = standing[value];
            return (
              <li key={value}>
                <Pill tone={STANDING_TONES[status]}>
                  {label}: {STANDING_WORDS[status]}
                </Pill>
              </li>
            );
          })}
        </ul>
      )}
      {unknown.length > 0 && (
        <p className="m-0 text-meta text-text-muted">
          {new Intl.ListFormat("en", { type: "conjunction" }).format(
            unknown.map(({ label }) => label)
          )}{" "}
          legality unknown
        </p>
      )}
    </>
  );
}
