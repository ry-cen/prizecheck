import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { useToast, useShownToastId, type ToastInput } from "./ui/Toast";

/** The notice an inventory change leaves (ticket 107), whichever game made it: its text and, while one is offered,
 * the Undo record it is about. The game's inventory owns the notice; useUndoNotice draws it. A new `id` is a new toast,
 * and the same id changes the toast on screen in place. */
export type UndoNotice<Entry> = {
  id: number;
  message: string;
  /** The Undo record offered, or null when none is. */
  entry: Entry | null;
  /** The API refused this Undo as incompatible: it shows as unavailable and can be dismissed. */
  unavailable: boolean;
  /** A delayed notice: the host version when its work began. The mirror draws it only while no other owner has shown since. */
  since?: number;
  /** The collector acted on the toast (Undo, Dismiss Undo): its first usable button takes focus. */
  focus?: boolean;
  /** A failure or outcome with no Undo to press that has no other home: it stays until dismissed or replaced,
   * where a plain confirmation leaves on its own. */
  sticky?: boolean;
  /** Where the collector may go next, beside Undo: a sort that moved cards for Decks offers Decks (#808). */
  link?: { label: string; onAction: () => void };
};

type Options<Entry> = {
  toast: UndoNotice<Entry> | null;
  busy: boolean;
  /** False while another page is shown, or a sheet or drawer covers the page: the toast leaves with the page and
   * comes back with it, still offering its Undo. */
  shown: boolean;
  /** The host id of this owner's notice while it is drawn, for the owner's notice turn (`noticeTurn` in
   * games/pokemon/inventoryUndoNotice.ts). */
  hostNotice: { current: number | null };
  onSuperseded: (stateId: number) => void;
  onUndo: () => void;
  onDismiss: () => void;
  onClose: () => void;
};

/**
 * An inventory notice and its Undo on the kit's one toast host (#165). The owner keeps the notice's state; this shows
 * it, changes it in place while it stays the same notice (Undo arriving, busy, expiry), and takes it down. Undo applies
 * the newest record; one the API refused shows as "Undo unavailable" with "Dismiss Undo" to reach an older one.
 * Dismiss closes the notice. A toast from elsewhere in the app replaces it, and the owner's next notice replaces that.
 * Returns `focus`, which moves focus to the toast's first usable button (for a skip link) and says whether it could.
 */
export function useUndoNotice<Entry>({
  toast,
  busy,
  shown,
  hostNotice,
  onSuperseded,
  onUndo,
  onDismiss,
  onClose,
}: Options<Entry>) {
  const kit = useToast();
  const shownId = useShownToastId();
  const live = useRef({ onUndo, onDismiss, onClose, onSuperseded });
  live.current = { onUndo, onDismiss, onClose, onSuperseded };
  // The kit toast that shows `toast`, and which state it shows.
  const current = useRef<{ kitId: number; stateId: number } | null>(null);
  // The newest state whose request for focus was honoured: a toast shown again (back on the page)
  // doesn't take focus a second time.
  const focused = useRef(0);
  const published = useRef(0);

  useEffect(() => {
    if (!toast || !shown) {
      if (current.current) kit.dismiss(current.current.kitId);
      current.current = null;
      hostNotice.current = null;
      return;
    }
    const entry = toast.entry;
    const input: ToastInput = {
      message: toast.message,
      action: !entry
        ? undefined
        : toast.unavailable
          ? { label: "Undo unavailable", onAction: () => {}, disabled: true }
          : {
              label: "Undo",
              onAction: () => live.current.onUndo(),
              busy,
              keepOpen: true,
            },
      secondaryAction:
        entry && toast.unavailable
          ? {
              label: "Dismiss Undo",
              onAction: () => live.current.onDismiss(),
              busy,
              keepOpen: true,
            }
          : toast.link
            ? { ...toast.link, keepOpen: true }
            : undefined,
      onDismiss: () => live.current.onClose(),
      // A confirmation with no Undo leaves on its own; the owner forgets it too, so it isn't drawn again on return.
      sticky: toast.sticky,
      onExpire: () => live.current.onSuperseded(toast.id),
      focus: !!toast.focus && toast.id > focused.current,
    };
    if (toast.focus) focused.current = Math.max(focused.current, toast.id);
    if (current.current?.stateId === toast.id)
      kit.update(current.current.kitId, input);
    else {
      if (toast.since !== undefined && toast.id > published.current) {
        const now = kit.getVersion();
        if (now !== toast.since && now !== hostNotice.current) {
          published.current = toast.id;
          current.current = { kitId: 0, stateId: toast.id };
          live.current.onSuperseded(toast.id);
          return;
        }
      }
      current.current = { kitId: kit.show(input), stateId: toast.id };
      hostNotice.current = current.current.kitId;
      published.current = Math.max(published.current, toast.id);
    }
  }, [toast, busy, shown, kit]);

  // Signing out unmounts the owner: its toast goes with it.
  useEffect(
    () => () => {
      if (current.current) kit.dismiss(current.current.kitId);
      current.current = null;
      hostNotice.current = null;
    },
    [kit]
  );

  return {
    shown: shownId !== null && shownId === current.current?.kitId,
    focus: () => !!current.current && kit.focus(current.current.kitId),
  };
}

/** An Undo record expires after ten minutes; its button goes with it. When the offered record `entryId` reaches
 * `expiresAt`, the notice still about it says "Undo expired." and offers nothing. */
export function useUndoExpiry<Entry extends { id: string }>(
  entryId: string | undefined,
  expiresAt: string | undefined,
  setNotice: Dispatch<SetStateAction<UndoNotice<Entry> | null>>
) {
  useEffect(() => {
    if (!entryId || !expiresAt) return;
    const timer = window.setTimeout(
      () =>
        setNotice((current) =>
          current?.entry?.id === entryId
            ? {
                ...current,
                message: "Undo expired.",
                entry: null,
                unavailable: false,
              }
            : current
        ),
      Math.max(0, Date.parse(expiresAt) - Date.now())
    );
    return () => window.clearTimeout(timer);
  }, [entryId, expiresAt, setNotice]);
}

/** What an offered Undo would undo; unnamed Locations are omitted. */
export function undoOfferText(
  entry: {
    action: string;
    source_id: string | null;
    destination_id: string | null;
    source_count: number;
  },
  name: (locationId: string) => string | null,
  which: "last" | "earlier"
): string {
  const word = entry.action === "remove" ? "Inventory Removal" : entry.action;
  const source = entry.source_id ? name(entry.source_id) : null;
  const destination = entry.destination_id ? name(entry.destination_id) : null;
  const from =
    entry.action === "add"
      ? ""
      : source
        ? ` from ${source}`
        : entry.source_count > 1
          ? ` from ${entry.source_count} locations`
          : "";
  const to =
    entry.action !== "remove" && destination ? ` to ${destination}` : "";
  return `You can still undo your ${which} ${word}${from}${to}.`;
}
