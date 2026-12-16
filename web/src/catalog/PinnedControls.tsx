import {
  Component,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";

/** "page": under the app header (none on a Pokémon phone), over the page; "panel": the same, over a panel's Felt
 * (a deck builder's Library); "dialog": the top of the dialog's body, or of a scrolling panel. */
export type Stick = "page" | "panel" | "dialog";

const UNDER_HEADER =
  "**:scroll-mt-[calc(var(--layout-sticky-top)+var(--catalog-pinned-height,0px)+var(--focus-width)+var(--focus-offset))]";
/**
 * Keeps a tile focused under the pinned controls (closing its card, or the keyboard) scrolled to just below them.
 * Goes on the tile list, which must share a parent with PinnedControls: it reads the height published there.
 */
export const PINNED_CLEARANCE: Record<Stick, string> = {
  page: UNDER_HEADER,
  panel: UNDER_HEADER,
  dialog:
    "**:scroll-mt-[calc(var(--catalog-pinned-height,0px)+var(--focus-width)+var(--focus-offset))]",
};

/**
 * Where the box pins, its margins, and the background the tiles scroll under. "page" and "panel" take -mt-3, so their
 * top padding stands in for the gap above and the search box sits where it did before it was pinned. A sticky box stops
 * inside its scroller's padding, and both "dialog" scrollers (the dialog's body, the builder's Library column) pad p-4:
 * -top-4 lets the box pin flush with their top, so no scrolled tile shows above it (#890). Unscrolled it starts at that
 * padding, 16 px down, and -mb-3 keeps the tiles flush under its border. A short screen pins nothing and keeps -mt-3.
 */
const BOX: Record<Stick, string> = {
  page: "top-(--layout-sticky-top) -mt-3 bg-bg",
  panel: "top-(--layout-sticky-top) -mt-3 bg-surface",
  dialog: "-top-4 mt-0 -mb-3 bg-surface short:-mt-3 short:mb-0",
};

type Held = { element: Element; top: number };

/**
 * Keeps what follows the pinned controls (the tiles) where it was on screen when the add bar comes or goes, by scrolling
 * the controls' scroller by however far it moved. Without it the first + pushes the tiles down by the bar's height, so a
 * second tap meant for the same + lands elsewhere, and −, Clear or Add pull them back up. Chrome's scroll anchoring
 * may already have held them by the time this measures, in which case nothing is left to scroll; WebKit has none.
 * A class for getSnapshotBeforeUpdate, the one place that measures before React changes the page.
 */
class HoldBelow extends Component<{
  shown: boolean;
  box: RefObject<HTMLDivElement | null>;
}> {
  getSnapshotBeforeUpdate(before: { shown: boolean }): Held | null {
    const element = this.props.box.current?.nextElementSibling;
    if (before.shown === this.props.shown || !element?.getClientRects().length)
      return null;
    return { element, top: element.getBoundingClientRect().top };
  }
  componentDidUpdate(_: unknown, __: unknown, held: Held | null) {
    if (!held?.element.isConnected) return;
    const moved = held.element.getBoundingClientRect().top - held.top;
    if (moved === 0) return;
    let scroller = held.element.parentElement;
    while (
      scroller &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement;
    (scroller ?? document.scrollingElement)?.scrollBy({
      top: moved,
      behavior: "instant",
    });
  }
  render() {
    return null;
  }
}

/**
 * A Catalog's search box and Filters button, with the add bar above them while it shows (#773), pinned while the gallery
 * scrolls under them, so the collector can change a search, queue a card and search again without scrolling back up.
 * A deck builder's Library pins its heading, search and Filters the same way (#876).
 * A phone pins them too, with the bar kept to one row there (AddBar's compact layout, #775), and a screen too short to
 * pin controls (short, at any width) pins nothing. The pinned height goes to its parent as --catalog-pinned-height for
 * PINNED_CLEARANCE.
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
  const hasBar = !!bar;
  useLayoutEffect(() => {
    const element = box.current;
    const scope = element?.parentElement;
    const view = element?.ownerDocument.defaultView;
    if (!element || !scope || !view) return;
    const measure = () => {
      const pinned = view.getComputedStyle(element).position === "sticky";
      scope.style.setProperty(
        "--catalog-pinned-height",
        `${pinned ? element.offsetHeight : 0}px`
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
    return () => {
      view.removeEventListener("resize", measure);
      observer?.disconnect();
      scope.style.removeProperty("--catalog-pinned-height");
    };
  }, []);
  return (
    <div
      ref={box}
      className={`sticky ${BOX[stick]} z-(--layer-sticky) box-border flex min-w-0 flex-col gap-3 border-b border-border py-3 short:static`}
    >
      {bar}
      {children}
      <HoldBelow shown={hasBar} box={box} />
    </div>
  );
}
