import { useId, useState, type ReactNode } from "react";
import { ExportOutput } from "./ExportOutput";
import { EXPORT_FAILED } from "./usePreparedExport";

const DOWNLOAD_NAME = "tcgplayer-mass-entry.txt";

/** TCGplayer's Mass Entry page, the only address a list's link opens. */
const MASS_ENTRY = /^https:\/\/www\.tcgplayer\.com\/massentry(\?|$)/;

const REASONS = {
  missing_mapping:
    "Some cards can't be opened in TCGplayer from here, so there's no link. Copy or download the text below; it lists every card.",
  encoded_length:
    "This list is too long to open as a TCGplayer link. Copy or download the text below; it lists every card.",
  quantity_unsupported:
    "A TCGplayer link can carry at most 999 copies of one card. Copy or download the text below; it keeps every quantity.",
};

/** One list to open or paste in TCGplayer Mass Entry, as the export routes answer it. */
export type MassEntryList = {
  status: "link" | "text" | "empty";
  url: string | null;
  fallback_reason: keyof typeof REASONS | null;
  text: string | null;
  byte_length: number;
  line_count: number;
  less_specific_count: number;
  total_copies: string;
};
export type PreparedList = {
  view: MassEntryList;
  /** The list's text file, for a list too large to show. */
  downloadHref?: string;
};
export type MassEntryChecks = {
  /** The copies the export covers; "0" leaves nothing to prepare. */
  total: string;
  /** How a Pokémon Deck's size compares with 60. Left out, nothing is said about it. */
  size_status?: string;
  shortage?: string;
  excess?: string;
  disclaimer?: string;
};

/**
 * The TCGplayer Mass Entry export both games show: Prepare, then a link to TCGplayer, or the text to paste there when
 * no link can carry it. TCGplayer picks one finish for a whole list, so a game whose link can't name a finish sends its
 * Foil copies as a second list, `foil`.
 */
export function MassEntryPanel({
  checks,
  busy,
  onPrepare,
  view,
  downloadHref,
  foil,
  notice,
  emptyMessage = "No cards",
  subject = "this Deck",
  deckWording = "Deck",
}: {
  checks: MassEntryChecks;
  busy: boolean;
  onPrepare: () => void;
  view: MassEntryList | null;
  downloadHref?: string;
  foil?: PreparedList | null;
  notice: string;
  /** What an empty export says ("No cards"; the deck builder's not-owned choice says there's nothing to buy). */
  emptyMessage?: string;
  /** What the export covers, in "shows no price for this Deck" (the Want List's Buy on TCGplayer: "these cards"). */
  subject?: string;
  /** "Deck" or "Decks": the less-specific line compares a row with the Printing in your Deck(s). */
  deckWording?: "Deck" | "Decks";
}) {
  const idBase = useId();
  // The list whose link waits for its confirmation: one at a time, and never one from an earlier export.
  const [confirming, setConfirming] = useState<MassEntryList | null>(null);
  const empty = checks.total === "0";
  const size =
    !checks.size_status || checks.size_status === "complete" ? null : (
      <p>
        This Deck has {checks.total} cards, not 60 (
        {checks.size_status === "shortage"
          ? `${checks.shortage} short`
          : `${checks.excess} over`}
        ). It can still be exported; nothing here says whether it is legal to
        play.
      </p>
    );
  const disclaimer = (
    <>
      {checks.disclaimer && <p>{checks.disclaimer}</p>}
      <p>{`Opening TCGplayer does not buy anything and shows no price for ${subject}.`}</p>
    </>
  );
  const finish = (
    <p>Turn off Normal on TCGplayer for this list, so you get Foil copies.</p>
  );
  const main = view && { view, downloadHref };
  const both = main && foil && main.view.status !== "empty";

  return (
    <section aria-label="TCGplayer export">
      <h3>TCGplayer Mass Entry</h3>
      <button type="button" disabled={busy || empty} onClick={onPrepare}>
        {busy ? "Preparing…" : "Prepare TCGplayer Export"}
      </button>
      {both ? (
        <>
          {size}
          <section aria-labelledby={`${idBase}-main`}>
            <h4 id={`${idBase}-main`} className="text-meta font-semibold">
              Main List
            </h4>
            <ListToBuy
              list={main}
              deckWording={deckWording}
              confirming={confirming}
              onConfirming={setConfirming}
            />
          </section>
          <section aria-labelledby={`${idBase}-foil`}>
            <h4 id={`${idBase}-foil`} className="text-meta font-semibold">
              Foil List
            </h4>
            {finish}
            <ListToBuy
              list={foil}
              deckWording={deckWording}
              confirming={confirming}
              onConfirming={setConfirming}
            />
          </section>
          {disclaimer}
        </>
      ) : (
        <>
          {foil && finish}
          <ListToBuy
            list={foil ?? main}
            deckWording={deckWording}
            confirming={confirming}
            onConfirming={setConfirming}
            empty={empty}
            emptyMessage={emptyMessage}
            size={size}
            disclaimer={disclaimer}
            notice={notice}
          />
        </>
      )}
    </section>
  );
}

/** One list's link, with its confirmation, or its text. */
function ListToBuy({
  list,
  deckWording,
  confirming,
  onConfirming,
  empty,
  emptyMessage,
  size,
  disclaimer,
  notice,
}: {
  list: PreparedList | null;
  deckWording: "Deck" | "Decks";
  confirming: MassEntryList | null;
  onConfirming: (list: MassEntryList | null) => void;
  empty?: boolean;
  emptyMessage?: string;
  size?: ReactNode;
  disclaimer?: ReactNode;
  notice?: string;
}) {
  const view = list?.view ?? null;
  const text = view?.status === "text" ? view : null;
  const url =
    view?.status === "link" && view.url && MASS_ENTRY.test(view.url)
      ? view.url
      : null;
  return (
    <>
      {view && url && (
        <div>
          <p>
            {`Ready to open in TCGplayer: ${view.line_count} ${view.line_count === 1 ? "Printing" : "Printings"}, ${view.total_copies} ${view.total_copies === "1" ? "copy" : "copies"}.`}
          </p>
          <button type="button" onClick={() => onConfirming(view)}>
            Open in TCGplayer
          </button>
          {confirming === view && (
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Before you open TCGplayer"
              onKeyDown={(event) => {
                if (event.key === "Escape") onConfirming(null);
              }}
            >
              <p>
                Product matching does not guarantee the finish or condition of
                the cards TCGplayer selects. Review every selection on TCGplayer
                before you continue. Nothing is purchased by opening the page.
              </p>
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onConfirming(null)}
              >
                Continue to TCGplayer
              </a>{" "}
              <button
                type="button"
                autoFocus
                onClick={() => onConfirming(null)}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
      <ExportOutput
        label="TCGplayer Mass Entry"
        text={text?.text ?? null}
        byteLength={text?.byte_length ?? 0}
        downloadHref={text ? list?.downloadHref : undefined}
        downloadName={DOWNLOAD_NAME}
        empty={empty}
        emptyMessage={emptyMessage}
        warnings={
          <>
            {size}
            {text?.fallback_reason && <p>{REASONS[text.fallback_reason]}</p>}
            {text && text.less_specific_count > 0 && (
              <p>
                Less specific: {text.less_specific_count} of {text.line_count}{" "}
                rows give only a card name. TCGplayer may resolve a row to a
                different Printing than the one in your {deckWording}.
              </p>
            )}
          </>
        }
        disclaimer={disclaimer}
        status={view?.status === "link" && !url ? EXPORT_FAILED : notice}
        copyLabel="Copy Text"
        downloadLabel="Download Text"
      />
    </>
  );
}
