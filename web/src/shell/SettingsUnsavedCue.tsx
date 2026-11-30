import { useLayoutEffect, useRef } from "react";
import { Button } from "../ui/Button";

/**
 * The one-line strip the shell shows under its header while Settings is hidden and still holds a change that isn't
 * saved (settingsUnsaved.ts). It is sticky under the desktop header, so it is on screen wherever the page is scrolled;
 * on a phone it sits in the flow under the header, which scrolls away with the page and keeps clear of Collection's
 * own sticky header. There is no dismiss: it goes when the collector returns to Settings or the change is saved or
 * undone. It never takes focus, and it is not announced itself: the shell's status line says it once.
 *
 * `onHeight` reports the strip's height while it is up (0 when it unmounts), so pages with their own sticky elements
 * can clear it.
 */
export function SettingsUnsavedCue({
  message,
  onBack,
  onHeight,
}: {
  message: string;
  onBack: () => void;
  onHeight: (height: number) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const report = useRef(onHeight);
  report.current = onHeight;
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const measure = () => report.current(element.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return () => report.current(0);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      report.current(0);
    };
  }, []);
  return (
    <div
      ref={strip}
      data-testid="settings-unsaved-cue"
      className="sticky top-header z-(--layer-sticky) box-border flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface-raised px-7 py-2 compact:px-4 phone:static phone:px-3"
    >
      <p className="m-0 min-w-0 flex-1 basis-60 text-body text-text">
        {message}
      </p>
      <Button type="button" onClick={onBack}>
        Back to Settings
      </Button>
    </div>
  );
}
