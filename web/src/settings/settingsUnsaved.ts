import { createContext, useContext, useEffect } from "react";

/**
 * Settings stays mounted, with its drafts, while another page is shown, and the browser still asks before a reload
 * throws them away. This module is how the shell learns which Settings fields hold a change that isn't saved, so it can
 * say so (a strip under its header, never a toast) while Settings is hidden.
 *
 * The labels are the fields' own, in page order; `data-unsaved-field` on each input carries the key the shell uses to
 * put focus back on the first one still unsaved.
 */
export const UNSAVED_FIELDS = [
  { label: "Display Name", key: "display-name" },
  { label: "Handle", key: "handle" },
  { label: "Zip code", key: "zip" },
] as const;

export type SettingsUnsavedReport = (fields: readonly string[]) => void;

/** Provided by the shell. Outside it, reporting does nothing. */
export const SettingsUnsavedScope = createContext<SettingsUnsavedReport | null>(
  null
);

/**
 * What the unsaved-changes cue says about the fields that hold a change that isn't saved (their labels, in page order),
 * or null when there are none: "Your Display Name change isn't saved." / "Your Handle and Zip code changes aren't
 * saved."
 */
export function unsavedNotice(fields: readonly string[]): string | null {
  if (fields.length === 0) return null;
  const list =
    fields.length === 1
      ? fields[0]
      : `${fields.slice(0, -1).join(", ")} and ${fields[fields.length - 1]}`;
  return fields.length === 1
    ? `Your ${list} change isn't saved.`
    : `Your ${list} changes aren't saved.`;
}

/** The input's `data-unsaved-field` key for a field label. */
export function unsavedFieldKey(label: string): string | null {
  return UNSAVED_FIELDS.find((field) => field.label === label)?.key ?? null;
}

/**
 * Settings calls this with the fields that hold a change that isn't saved (Privacy's and Open discovery's lists,
 * merged in page order). It reports `[]` when Settings unmounts, so a signed-out or replaced page leaves no cue.
 */
export function useReportSettingsUnsaved(fields: readonly string[]) {
  const report = useContext(SettingsUnsavedScope);
  const key = fields.join("\n");
  useEffect(() => {
    report?.(key === "" ? [] : key.split("\n"));
  }, [report, key]);
  useEffect(() => () => report?.([]), [report]);
}
