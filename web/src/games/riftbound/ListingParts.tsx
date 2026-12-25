import type { RefObject } from "react";
import { GalleryEnd } from "../../ui/scrollAhead";
import type { ListingState } from "./listing";

const CHANGED = {
  collection: "Your Collection changed, so these cards were updated.",
  catalog: "The Catalog changed, so these cards were updated.",
};

/** Says that the cards shown were read again after a change made elsewhere. Always there beside the cards, so it is
 * announced. */
export function ListingNotice({
  listing: { changed },
}: {
  listing: Pick<ListingState, "changed">;
}) {
  return (
    <p
      role="status"
      className="m-0 text-meta font-medium text-text empty:sr-only"
    >
      {changed && CHANGED[changed]}
    </p>
  );
}

/** How much of a Catalog listing is on screen. */
export const showing = (loaded: number, total: number) =>
  `Showing ${loaded.toLocaleString()} of ${total.toLocaleString()} ${total === 1 ? "card" : "cards"}`;

/** The end of a gallery's loaded tiles. `all` says that every card is shown, once a gallery that grew has. */
export function ListingEnd({
  listing,
  sentinel,
  all,
}: {
  listing: ListingState;
  sentinel: RefObject<HTMLDivElement | null>;
  all: string;
}) {
  return (
    <GalleryEnd
      sentinel={sentinel}
      canLoad={listing.canLoad}
      loading={listing.loadingMore}
      failure={listing.failedMore ? "More cards couldn't be loaded." : ""}
      onRetry={listing.retry}
      end={listing.grew && !listing.unfinished ? all : ""}
    />
  );
}

/** A new search, filter or layout starts at the top of its cards: scrolled past them, the page goes back to where
 * `results` begin. Their `scroll-mt-*` keeps them clear of the header. */
export function toStartOf(results: HTMLElement | null) {
  if (!results) return;
  const past =
    results.getBoundingClientRect().top -
    parseFloat(getComputedStyle(results).scrollMarginTop);
  if (past < 0) window.scrollBy({ top: past, behavior: "instant" });
}
