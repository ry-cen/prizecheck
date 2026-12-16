import { useReadOnShow } from "../../../shell/keptRead";
import { useEffect, useId, useRef, useState } from "react";
import type { TreeLocation } from "../../../location_generated";
import { getLocationTree } from "../location_generated";
import { indexLocations } from "../../../workspace/locationTree";
import {
  FOR_TRADE_BEYOND_FRIENDS,
  FOR_TRADE_CHANGE_HINT,
} from "../trades/nearYouMessages";
import { useDiscoveryVisibility } from "../../../settings/useVisibleBeyondFriends";
import { useSettingsSectionSettled } from "../../../settings/settingsNavigation";
import { useSummaryProblem } from "../../../settings/summaryProblem";

type Load =
  { kind: "loading" } | { kind: "ready"; paths: string[] } | { kind: "failed" };

/**
 * Settings › Privacy's summary of For Trade Locations (Trading #283): the Locations the collector marked, by full
 * path, topmost marks only. Everything inside each one, apart from Decks, is offered too. Marking happens in each
 * Location's settings in Collection (#292); this only lists them. Rendered inside the Privacy section beside Hidden Locations.
 */
export function ForTradeLocationsSection({ active }: { active: boolean }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  // The wording below also depends on the discovery read, so the section is settled once both have answered.
  const { beyond, settled: discoverySettled } = useDiscoveryVisibility(active);
  useSettingsSectionSettled(
    "for-trade-locations",
    load.kind !== "loading" && discoverySettled
  );
  useSummaryProblem(
    "for-trade-locations",
    load.kind === "failed" ? "Couldn't load For Trade Locations" : null
  );
  const headingId = `${useId()}-heading`;
  const generation = useRef(0);
  function read() {
    const mine = ++generation.current;
    return getLocationTree()
      .then(({ locations }) => {
        if (mine !== generation.current) return;
        const index = indexLocations(locations);
        const paths = locations
          .filter(
            (node: TreeLocation) =>
              node.for_trade === true && !node.for_trade_by
          )
          .map((node) => index.path(node.id))
          .sort((a, b) =>
            a.localeCompare(b, undefined, {
              numeric: true,
              sensitivity: "base",
            })
          );
        setLoad({ kind: "ready", paths });
      })
      .catch(() => {
        if (mine !== generation.current) return;
        setLoad((current) =>
          current.kind === "ready" ? current : { kind: "failed" }
        );
      });
  }
  useEffect(() => {
    void read();
    return () => {
      generation.current++;
    };
  }, []);
  useReadOnShow(active, load.kind === "failed", () => void read());
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h3 id={headingId} className="m-0 text-body font-semibold">
        For Trade
      </h3>
      {load.kind === "loading" && (
        <p className="m-0 text-meta text-text-muted">Loading…</p>
      )}
      {load.kind === "failed" && (
        <p role="alert" className="m-0 text-meta text-danger">
          Your For Trade Locations are temporarily unavailable. Please retry.
        </p>
      )}
      {load.kind === "ready" && load.paths.length === 0 && (
        <p className="m-0 text-meta text-text-muted">
          Nothing is offered for trade. To offer a Location's cards, open its
          settings from the gear beside it in Collection and choose For Trade.
        </p>
      )}
      {load.kind === "ready" && load.paths.length > 0 && (
        <>
          <p className="m-0 text-meta text-text-muted">
            {beyond
              ? `${FOR_TRADE_BEYOND_FRIENDS} ${FOR_TRADE_CHANGE_HINT}`
              : "Friends can trade for the cards in these Locations and everything inside them, apart from Decks. Change this in each Location's settings in Collection."}
          </p>
          <ul
            aria-labelledby={headingId}
            className="m-0 flex list-disc flex-col gap-1 pl-5"
          >
            {load.paths.map((path) => (
              <li key={path} className="text-body">
                {path}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
