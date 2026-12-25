import { useEffect, useRef, type RefObject } from "react";
import { Button } from "./Button";

/**
 * Asks for a gallery's next step before the collector runs out of tiles: when a sentinel after the last tile comes
 * within `margin` of the scroller's edge, or when focus reaches the last tile, the keyboard's path past the loaded ones.
 */
export function useScrollAhead({
  canLoad,
  loadMore,
  loading,
  count,
  margin,
  root = null,
  active = true,
}: {
  /** More tiles can be asked for. */
  canLoad: boolean;
  loadMore: () => void;
  loading: boolean;
  /** Tiles loaded. */
  count: number;
  /** An IntersectionObserver rootMargin: how far ahead of the scroller's edge to load. */
  margin: string;
  /** The gallery's own scroller; the window without one. */
  root?: RefObject<HTMLElement | null> | null;
  /** False while the gallery is kept out of sight. */
  active?: boolean;
}) {
  const sentinel = useRef<HTMLDivElement>(null);
  // Observing again after each step (the count changes) asks once more while the sentinel is still in reach.
  useEffect(() => {
    const element = sentinel.current;
    if (
      !element ||
      !canLoad ||
      !active ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { root: root?.current ?? null, rootMargin: margin }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [canLoad, active, count, loading, loadMore, root, margin]);
  return {
    sentinel,
    /** The onFocus of the tile at `index`. */
    onTileFocus: (index: number) =>
      index === count - 1 && canLoad ? loadMore : undefined,
  };
}

const LINE = "m-0 text-meta text-text-subtle outline-none";

/** What follows a gallery's last tile: the sentinel, a failed step with its Retry, and what is loading or shown. */
export function GalleryEnd({
  sentinel,
  canLoad,
  loading,
  failure = "",
  onRetry,
  end,
}: {
  sentinel: RefObject<HTMLDivElement | null>;
  canLoad: boolean;
  loading: boolean;
  /** Why the last step failed. */
  failure?: string;
  onRetry?: () => void;
  /** Says that every card is shown, "" until it is. A gallery without it announces its loading instead. */
  end?: string;
}) {
  const place = useRef<HTMLParagraphElement>(null);
  const retry = () => {
    // Retry goes away once pressed: the keyboard stays at the end of the gallery.
    place.current?.focus({ preventScroll: true });
    onRetry?.();
  };
  const progress = loading ? "Loading more cards…" : "";
  return (
    <>
      {canLoad && <div ref={sentinel} aria-hidden="true" className="h-px" />}
      {failure && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 text-body text-danger"
        >
          <p className="m-0">{failure}</p>
          <Button onClick={retry}>Retry</Button>
        </div>
      )}
      {end === undefined ? (
        <p ref={place} tabIndex={-1} aria-live="polite" className={LINE}>
          {progress}
        </p>
      ) : (
        <>
          {/* The list is marked busy while a step loads; only the end of the list is announced. */}
          <p className={`${LINE} empty:hidden`}>{progress}</p>
          {/* Always in the page, so a screen reader is watching it before its text arrives. */}
          <p ref={place} tabIndex={-1} aria-live="polite" className={LINE}>
            {end}
          </p>
        </>
      )}
    </>
  );
}
