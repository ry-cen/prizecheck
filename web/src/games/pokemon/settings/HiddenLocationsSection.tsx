import { useReadOnShow } from "../../../shell/keptRead";
import { useEffect, useId, useRef, useState } from "react";
import type { TreeLocation } from "../../../location_generated";
import { getLocationTree } from "../location_generated";
import { indexLocations } from "../../../workspace/locationTree";
import { useSettingsSectionSettled } from "../../../settings/settingsNavigation";
import { useSummaryProblem } from "../../../settings/summaryProblem";

type Load =
  { kind: "loading" } | { kind: "ready"; paths: string[] } | { kind: "failed" };

/**
 * Settings › Privacy's summary of Hidden Locations (social network #249): the Locations the collector hid from
 * Friends, by full path. Everything inside each one is hidden too. Hiding and showing happen in Collection's Manage
 * locations; this only lists them. Rendered inside the Privacy section (#246), under its own heading.
 */
export function HiddenLocationsSection({ active }: { active: boolean }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  useSettingsSectionSettled("hidden-locations", load.kind !== "loading");
  useSummaryProblem(
    "hidden-locations",
    load.kind === "failed" ? "Couldn't load Hidden Locations" : null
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
          .filter((node: TreeLocation) => node.hidden)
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
        Hidden from Friends
      </h3>
      {load.kind === "loading" && (
        <p className="m-0 text-meta text-text-muted">Loading…</p>
      )}
      {load.kind === "failed" && (
        <p role="alert" className="m-0 text-meta text-danger">
          Your Hidden Locations are temporarily unavailable. Please retry.
        </p>
      )}
      {load.kind === "ready" && load.paths.length === 0 && (
        <p className="m-0 text-meta text-text-muted">
          Friends can see every Location. To hide one, open its settings from
          the gear beside it in Collection and choose Hide from Friends.
        </p>
      )}
      {load.kind === "ready" && load.paths.length > 0 && (
        <>
          <p className="m-0 text-meta text-text-muted">
            Friends can't see these Locations or anything inside them. Change
            this in each Location's settings in Collection.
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
