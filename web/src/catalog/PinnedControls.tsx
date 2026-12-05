import { useLayoutEffect, useRef, type ReactNode } from "react";

/** "page": under the app header (none on a Pokémon phone); "dialog": the top of the dialog's body. */
export type Stick = "page" | "dialog";

/**
 * Keeps a tile focused under the pinned controls (closing its card, or the keyboard) scrolled to just below them.
 * Goes on the tile list, which must share a parent with PinnedControls: it reads the height published there.
 */
export const PINNED_CLEARANCE: Record<Stick, string> = {
  page: "**:scroll-mt-[calc(var(--layout-sticky-top)+var(--catalog-pinned-height,0px)+var(--focus-width)+var(--focus-offset))]",
  dialog:
    "**:scroll-mt-[calc(var(--catalog-pinned-height,0px)+var(--focus-width)+var(--focus-offset))]",
};

/**
 * A Catalog's add bar (in Add mode), search box and filter row (#773), pinned while the gallery scrolls under them, so
 * the collector can change a search without scrolling back up. Its height goes to its parent as
 * --catalog-pinned-height for PINNED_CLEARANCE.
 */
export function PinnedControls({
  stick,
  children,
}: {
  stick: Stick;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    const scope = element?.parentElement;
    if (!element || !scope) return;
    const measure = () =>
      scope.style.setProperty(
        "--catalog-pinned-height",
        `${element.offsetHeight}px`
      );
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      scope.style.removeProperty("--catalog-pinned-height");
    };
  }, []);
  return (
    // Its top padding takes the place of the gap above it, so the search box sits where it did before it was pinned.
    <div
      ref={box}
      className={`sticky ${stick === "page" ? "top-(--layout-sticky-top) bg-bg" : "top-0 bg-surface"} z-(--layer-sticky) box-border flex min-w-0 flex-col gap-3 -mt-3 border-b border-border py-3`}
    >
      {children}
    </div>
  );
}
