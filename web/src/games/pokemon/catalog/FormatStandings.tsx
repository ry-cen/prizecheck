import type { EditionStandings } from "../catalog_browse_generated";
import { FormatStandings as Standings } from "../../../ui/FormatStandings";
import { FORMATS } from "./browseText";

/** Card facts can leave several Formats unknown. Explain that once, without internal reasons. */
export function FormatStandings(props: {
  standing: EditionStandings;
  labelledBy: string;
}) {
  return <Standings formats={FORMATS} {...props} />;
}
