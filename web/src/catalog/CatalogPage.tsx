import {
  catalogCardHref,
  catalogHref,
  canonicalCatalogId,
  parseCatalogCard,
  parseCatalogView,
  type CatalogCard,
  type CatalogView,
} from "./catalogUrl";
import { useCallback, useEffect, useRef, useState } from "react";
import { readMetadataReportLink } from "../games/pokemon/metadataReportLink";
import { CatalogGallery } from "./CatalogGallery";
import type { CardRequest } from "./CatalogCardPopup";

type Props = {
  /** False while the shell keeps the page mounted but hidden. */
  active: boolean;
  address: string;
  onNavigate: (
    address: string,
    options?: {
      replace?: boolean;
      preserveScroll?: boolean;
      overlay?: boolean;
    }
  ) => void;
  /** Closes the open card: back one entry when it was pushed, else replaces the address with this one. */
  onCloseCard: (address: string) => void;
  /** The app's last service message. */
  message: string;
};

/**
 * Catalog (#173, spec "Catalog"): the Edition gallery (catalog/CatalogGallery) with its card popup (#174), and no
 * sidebar. Every tile has a quick + (#175), and the gallery's add bar joins the pinned controls once a card is queued
 * (#775). A card-detail report filed from the popup is followed under Card reports (#774). The page stays mounted
 * while the collector is elsewhere, so the search, filters, queue, loaded rows and scroll are kept.
 */
export function CatalogPage({
  active,
  message,
  address,
  onNavigate,
  onCloseCard,
}: Props) {
  const lastAddress = useRef(address);
  if (active) lastAddress.current = address;
  const view = parseCatalogView(lastAddress.current);
  const routeCard = parseCatalogCard(lastAddress.current);
  // A view change while a card is open (the unknown-set reset of a shared link) keeps the card in the address.
  const changeView = (next: CatalogView) => {
    if (active)
      onNavigate(catalogCardHref(next, routeCard), {
        replace: true,
        preserveScroll: true,
        overlay: true,
      });
  };
  // The open card is written to the address, only while this page is the one shown.
  const activeRef = useRef(active);
  activeRef.current = active;
  const latest = useRef({ view, address: lastAddress.current });
  latest.current = { view, address: lastAddress.current };
  const onCardRoute = useCallback(
    (card: CatalogCard | null, how: "open" | "replace" | "close") => {
      if (!activeRef.current) return;
      const { view, address } = latest.current;
      if (how === "close") {
        onCloseCard(catalogHref(view));
        return;
      }
      const to = catalogCardHref(view, card);
      if (to === address) return;
      onNavigate(to, {
        ...(how === "replace" ? { replace: true } : {}),
        overlay: true,
        preserveScroll: true,
      });
    },
    [onNavigate, onCloseCard]
  );
  const [link, setLink] = useState<CardRequest | null>(null);
  const linkOpened = useCallback(() => setLink(null), []);

  // Consume one-use report parameters from the supplied address before making
  // any URL replacement. The shell must see the consumed address too, otherwise
  // its remembered Catalog tab would reopen the report on the next visit.
  useEffect(() => {
    if (!active) return;
    const next = new URL(lastAddress.current, window.location.origin);
    const params = next.searchParams;
    let changed = false;
    // The inspector's report link: `printing` and `edition` open the card with the Edition's report form.
    const printing = canonicalCatalogId(params.get("printing"));
    const link = readMetadataReportLink(next.href);
    const linkPrinting = canonicalCatalogId(link?.printingId ?? null);
    const linkEdition = canonicalCatalogId(link?.editionId ?? null);
    const report =
      link && linkPrinting && linkEdition
        ? { printingId: linkPrinting, editionId: linkEdition }
        : null;
    if (report)
      setLink({
        printingId: report.printingId,
        editionId: report.editionId,
        row: null,
        report: { kind: "metadata", editionId: report.editionId },
      });
    let cardId = canonicalCatalogId(params.get("card"));
    let editionId = canonicalCatalogId(params.get("edition"));
    if (params.has("printing")) {
      params.delete("printing");
      changed = true;
      // A `printing` alone is no link: it is only read beside an `edition`.
      if (printing && params.has("edition")) {
        cardId = printing;
        if (!report) editionId = null;
      }
    }
    // `edition` only means something beside a well-formed `card`.
    if (!cardId) editionId = null;
    if (cardId !== params.get("card") || editionId !== params.get("edition")) {
      params.delete("card");
      params.delete("edition");
      changed = true;
    }
    // A link from before #775 may carry the old Browse / Add to a Location `mode`, which means nothing now.
    if (params.has("mode")) {
      params.delete("mode");
      changed = true;
    }
    if (changed) {
      // Order as catalogCardHref writes it: the view, then the card.
      params.delete("card");
      params.delete("edition");
      if (cardId) params.set("card", cardId);
      if (cardId && editionId) params.set("edition", editionId);
      onNavigate(next.pathname + next.search + next.hash, {
        replace: true,
        preserveScroll: true,
        overlay: true,
      });
    }
  }, [active, address]);

  return (
    <main className="mx-auto box-border flex w-full max-w-7xl min-w-0 flex-col gap-4 px-7 py-7 phone:px-4 phone:py-5">
      <div className="mb-5 flex flex-wrap items-center gap-4 phone:mb-0 phone:gap-2">
        <h1 className="m-0 text-display font-semibold phone:text-heading">
          Catalog
        </h1>
      </div>
      <CatalogGallery
        active={active}
        view={view}
        onViewChange={changeView}
        addBar="queued"
        fixedTarget={null}
        undoToast
        stick="page"
        link={link}
        onLinkOpened={linkOpened}
        routeCard={routeCard}
        onCardRoute={onCardRoute}
      />
      <p role="alert" className="m-0 text-body text-danger">
        {message}
      </p>
    </main>
  );
}
