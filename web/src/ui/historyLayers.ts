/**
 * The kit's side of "a layer overlay owns one history entry". Each game's router (`games/pokemon/shell/useRoute`,
 * `games/riftbound/historyEntries`) installs itself here; a `Dialog` opened with `history` asks for an entry while it is
 * open. The kit never imports the router.
 */
export type LayerRouter = {
  /** Asks for a layer entry at the current address and returns its token, or null when it is refused (another layer
   * is live, the router is moving, the current entry is a routed overlay, or a leave guard is blocking): the dialog
   * then works as it always did, without an entry. `onGone` runs when Back (or any traversal) removes the entry,
   * given the id of the history entry the layer sat on; `onDemoted` when another modal opened over it and its entry
   * was taken away on purpose. */
  open(
    onGone: (owner: string | null, jumped?: boolean) => void,
    onDemoted: () => void
  ): string | null;
  /** Pops to beneath the token's entry if it is live; otherwise just unregisters it. */
  close(token: string): void;
  /** The router's current address (path + search). */
  address(): string;
  /** The id of the router's current history entry. */
  entry(): string;
  /** Takes the live layer's entry away (another modal is opening over it); a no-op with no live layer. */
  demote(): void;
  /** The pathname of the page change the router has queued and not yet made (a push or replace waiting for a layer's
   * entry to come down), or null when none is waiting. It is read from the queue, so a change that lands or is
   * dropped is no longer reported. */
  pending?(): string | null;
  /** Whether the current entry is a layer's: its dialog is open, or has closed and its entry is still coming down. */
  layered?(): boolean;
};

let router: LayerRouter | null = null;

/** useRoute installs itself on mount; returns the uninstall. Only one router at a time. */
export function installLayerRouter(next: LayerRouter): () => void {
  router = next;
  return () => {
    if (router === next) router = null;
  };
}

/** null when no router is installed (unit tests, a page without App) or the request is refused: the Dialog then
 * behaves as without `history`. */
export function openLayer(
  onGone: (owner: string | null, jumped?: boolean) => void,
  onDemoted: () => void = () => {}
): string | null {
  return router ? router.open(onGone, onDemoted) : null;
}

export function closeLayer(token: string): void {
  router?.close(token);
}

export function layerAddress(): string | null {
  return router ? router.address() : null;
}

/** The pathname a queued page change will show, or null when none is waiting (or there is no router). A toast shown
 * just before its own navigation is judged against it, not against the page the navigation is leaving. */
export function pendingPathname(): string | null {
  return router?.pending?.() ?? null;
}

/** Whether a layer's entry is still current. When it comes down the page is put back where it was scrolled. */
export function onLayerEntry(): boolean {
  return router?.layered?.() ?? false;
}

/** The id of the current history entry, or null without a router. A layer belongs to the entry it sat on. */
export function layerEntry(): string | null {
  return router ? router.entry() : null;
}

/** Another modal is opening: the live layer, if any, gives up its entry and goes on as a plain dialog. */
export function demoteLayer(): void {
  router?.demote();
}
