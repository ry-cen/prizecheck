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

/** Where the box pins, and the background the tiles scroll under. */
const BOX: Record<Stick, string> = {
  page: "top-(--layout-sticky-top) bg-bg",
  dialog: "top-0 bg-surface",
};

/** On a phone while the add bar shows only it pins, as it did before the search box joined it. */
const BAR_ON_PHONE: Record<Stick, string> = {
  page: "phone-pinned:sticky phone-pinned:top-(--layout-sticky-top) phone-pinned:z-(--layer-sticky)",
  dialog:
    "phone-pinned:sticky phone-pinned:top-0 phone-pinned:z-(--layer-sticky)",
};

/**
 * A Catalog's search box and filter row, with the add bar above them while it shows (#773), pinned while the gallery
 * scrolls under them, so the collector can change a search without scrolling back up. On a phone while the bar shows
 * only the bar pins, and a screen too short to pin controls (short, at any width) pins nothing. The height of what is
 * pinned goes to its parent as --catalog-pinned-height for PINNED_CLEARANCE.
 */
export function PinnedControls({
  stick,
  bar,
  children,
}: {
  stick: Stick;
  bar?: ReactNode;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const barBox = useRef<HTMLDivElement>(null);
  const hasBar = !!bar;
  useLayoutEffect(() => {
    const element = box.current;
    const scope = element?.parentElement;
    const view = element?.ownerDocument.defaultView;
    if (!element || !scope || !view) return;
    const measure = () => {
      const pinned = [element, barBox.current].find((el) => {
        if (!el) return false;
        const style = view.getComputedStyle(el);
        return style.display !== "contents" && style.position === "sticky";
      });
      scope.style.setProperty(
        "--catalog-pinned-height",
        `${pinned?.offsetHeight ?? 0}px`
      );
    };
    measure();
    // A resize can cross a breakpoint that changes what pins without changing its size.
    view.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(element);
    if (barBox.current) observer?.observe(barBox.current);
    return () => {
      view.removeEventListener("resize", measure);
      observer?.disconnect();
      scope.style.removeProperty("--catalog-pinned-height");
    };
  }, [hasBar]);
  return (
    // Its top padding takes the place of the gap above it, so the search box sits where it did before it was pinned.
    <div
      ref={box}
      className={`sticky ${BOX[stick]} z-(--layer-sticky) box-border flex min-w-0 flex-col gap-3 -mt-3 border-b border-border py-3 short:static ${hasBar ? "phone:contents" : "phone:static phone-pinned:sticky"}`}
    >
      {hasBar && (
        <div ref={barBox} className={BAR_ON_PHONE[stick]}>
          {bar}
        </div>
      )}
      {children}
    </div>
  );
}
