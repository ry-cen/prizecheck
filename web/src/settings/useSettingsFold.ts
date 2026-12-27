import { useCallback, useMemo, useRef, useState } from "react";
import type { SettingsFold, SettingsSectionId } from "./FoldedSection";
import { revealSection, toggleSection } from "./foldState";

const NONE: ReadonlySet<SettingsSectionId> = new Set();

/**
 * A Settings page's folded sections (#900), for SettingsFoldContext: one is open at a time, but one with unsaved fields
 * stays open beside it. Every section starts folded except `first`.
 */
export function useSettingsFold({
  unsaved = NONE,
  first,
}: {
  unsaved?: ReadonlySet<SettingsSectionId>;
  first?: SettingsSectionId;
}): SettingsFold {
  const latest = useRef(unsaved);
  latest.current = unsaved;
  const [open, setOpen] = useState<ReadonlySet<SettingsSectionId>>(
    () => new Set(first && [first])
  );
  const reveal = useCallback(
    (section?: SettingsSectionId) =>
      setOpen((previous) => revealSection(previous, section, latest.current)),
    []
  );
  const toggle = useCallback(
    (section: SettingsSectionId) =>
      setOpen((previous) => toggleSection(previous, section, latest.current)),
    []
  );
  return useMemo(() => ({ open, toggle, reveal }), [open, toggle, reveal]);
}
