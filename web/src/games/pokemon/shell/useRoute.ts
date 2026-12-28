import { useCallback, useEffect, useRef, useState } from "react";
import { installLayerRouter } from "../../../ui/historyLayers";
import { PAGES, opensPage, isViewAddress } from "./routes";
import {
  saveFocus,
  createPageEntryFocus,
  type PageEntryFocus,
  type SavedFocus,
  type PageFocus,
} from "../../../shell/restorePageFocus";

/** Session-only history positions: keep recent entries without growing with every navigation. */
const SCROLL_CACHE_LIMIT = 128;
/** An address without the parameters that open a list overlay over a page without changing the listing under it
 * (the Collection's Borrowed list). Two addresses that differ only by such a parameter show the same page. */
export function withoutListOverlays(address: string): string {
  const url = new URL(address, "http://prizecheck.invalid");
  if (!url.searchParams.has("borrowed")) return address;
  url.searchParams.delete("borrowed");
  return `${url.pathname}${url.search}${url.hash}`;
}
function save<K, V>(cache: Map<K, V>, key: K, value: V): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > SCROLL_CACHE_LIMIT)
    cache.delete(cache.keys().next().value!);
}

export type Route = {
  /** The address bar's path. */
  path: string;
  /** Full path and query; query-only navigation also rerenders consumers. */
  address: string;
  /** Identity of the current browser history entry. */
  entry: string;
  /** Pushes (or replaces) an address and shows it, without a page load. An open leave guard that blocks asks first;
   * `force` skips it, for sign-out. */
  navigate: (
    to: string,
    options?: {
      replace?: boolean;
      force?: boolean;
      preserveScroll?: boolean;
      overlay?: boolean;
    }
  ) => void;
  /** Closes a pushed overlay by going back one entry, or replaces a directly opened overlay address. Closing the
   * same pushed entry again before its Back lands (a double tap, then Escape) goes back only once. */
  closeOverlay: (to: string) => void;
  /** The current entry's saved scroll, with a last-visited fallback for tab roots. */
  scrollFor: (path: string) => number;
  /** The entry's heading request, or the saved opener for a history traversal. */
  focusFor: () => PageFocus | null;
};

/** A page that can't be left without asking (the proposal builder, Trading #284). */
export type LeaveGuard = {
  /** Whether leaving now would lose something, so it must ask. */
  blocks: () => boolean;
  /** Asks the collector; `leave` completes the navigation that was asked for. */
  ask: (leave: () => void) => void;
};

// Pages and nested command dialogs can independently own a leave boundary.
// Keep registrations separate so settling one never unregisters another.
type RegisteredGuard = { guard: LeaveGuard };
const guards: RegisteredGuard[] = [];
const blocking = (approved = new Set<RegisteredGuard>()) =>
  guards.some((entry) => !approved.has(entry) && entry.guard.blocks());

function askToLeave(
  leave: () => void,
  approved = new Set<RegisteredGuard>()
): void {
  const next = [...guards]
    .reverse()
    .find((entry) => !approved.has(entry) && entry.guard.blocks());
  if (!next) {
    leave();
    return;
  }
  next.guard.ask(() => {
    approved.add(next);
    // Recheck live authorities: another command may start while a collector
    // is answering a different surface's discard question.
    askToLeave(leave, approved);
  });
}

/** Registers this surface's guard while mounted; nested guards compose. */
export function useLeaveGuard(guard: LeaveGuard): void {
  useEffect(() => {
    const entry = { guard };
    guards.push(entry);
    return () => {
      const index = guards.indexOf(entry);
      if (index >= 0) guards.splice(index, 1);
    };
  }, [guard]);
}

const layersOf = (state: unknown): string[] => {
  const layers = (state as { prizecheckLayers?: unknown } | null)
    ?.prizecheckLayers;
  return Array.isArray(layers) ? (layers as string[]) : [];
};
/** What the one layer sits on: the entry under it, and an address the page asked for while it was open. */
type LayerBase = { entry: string; address?: string };
const baseOf = (state: unknown): LayerBase | null => {
  const base = (state as { prizecheckBase?: LayerBase } | null)?.prizecheckBase;
  return base && typeof base.entry === "string" ? base : null;
};

type NavigateOptions = {
  replace?: boolean;
  force?: boolean;
  preserveScroll?: boolean;
  overlay?: boolean;
};
/** Everything the router does to history goes through one queue, in the order it was asked for. */
type Op =
  | { k: "closeLayers"; token: string }
  | {
      /** A dialog that opened while the layer before it was coming down: its entry follows once that lands. */
      k: "openLayer";
      token: string;
      onGone: (owner: string | null, jumped?: boolean) => void;
      onDemoted: () => void;
      opener: SavedFocus | null;
    }
  | { k: "demote"; token: string }
  | { k: "closeRouted"; to: string }
  | {
      k: "push" | "replace";
      to: string;
      options: NavigateOptions;
      /** A push that first took a layer's entry down: the opener saved when the layer opened is what Back gives back. */
      afterLayer?: boolean;
    };
/** The one traversal the router has issued and not yet seen land, and what it should land on. */
type InFlight = {
  kind: "pop" | "bounce" | "normalize" | "guard";
  expect: (landed: unknown) => boolean;
  /** The routed entry it is closing, so a second close of it is not another traversal. */
  closing?: string;
  normalize?: { address: string; scroll: number | null };
  timer: ReturnType<typeof setTimeout>;
};
const TRAVERSAL_MS = 1500;
const landsOn = (entry: string) => (landed: unknown) =>
  (landed as { prizecheckEntry?: string } | null)?.prizecheckEntry === entry;
const landsOnParent =
  (parentEntry: string | null, address: string) => (landed: unknown) =>
    parentEntry
      ? landsOn(parentEntry)(landed)
      : window.location.pathname + window.location.search === address;

/**
 * Client-side routing on the History API. Each change records the scroll position of the page being left first, so a
 * kept-mounted page can be shown again where it was (the shell restores it).
 *
 * A leave guard (`useLeaveGuard`) can hold a page in place. Two paths reach it. `navigate` is every in-app address
 * change: when the guard blocks and the target is another path, it asks and runs the change only if the collector
 * agrees. Browser Back and Forward arrive in `onPopState` after the browser has already moved: the guard's entry is
 * pushed back on top (which drops the entry Back left and, for Forward, sits after the target), then it asks, and
 * agreeing goes back once, which lands on the target in both directions. Only those registrations are approved for
 * that popstate; a new pending command must still answer before navigation.
 *
 * A layer (ui/historyLayers.ts) is a dialog that owns one pushed entry at the page's address. There is at most one:
 * it is only made when it is the only modal, the current entry is not a routed overlay, nothing is moving and no
 * leave guard is blocking; otherwise the dialog works as it always did, without an entry. The entry lists its token
 * (`prizecheckLayers`) and names the entry under it (`prizecheckBase`). Back that drops the token tells its dialog
 * (`onGone`). Another modal opening over it takes its entry away again (`demote`) and both go on as plain dialogs. A
 * dialog that opens while the layer before it is only coming down (a panel that closes as it opens a dialog) is queued
 * behind that close and gets its entry once it lands.
 *
 * Everything the router does to history (closing a layer, closing a routed sheet, pushing a page) goes through one
 * queue, in the order it was asked for, with at most one traversal in flight. Each traversal says where it must land;
 * a landing that is not that (the collector pressed Back too) cancels everything queued behind it and is then handled
 * as the collector's own traversal. A replace with nothing queued, and a push or close with no layer open, run at
 * once.
 */
export function useRoute(): Route {
  const addressAt = () => window.location.pathname + window.location.search;
  const entryAt = () => {
    if (!window.history.state?.prizecheckEntry)
      window.history.replaceState(
        { ...window.history.state, prizecheckEntry: crypto.randomUUID() },
        ""
      );
    return window.history.state.prizecheckEntry as string;
  };
  const [address, setAddress] = useState(addressAt);
  const [entry, setEntry] = useState(entryAt);
  const [path, setPath] = useState(() => window.location.pathname);
  // Intent is session-only: reloads and history traversal never invent a forward entry.
  const headingEntry = useRef<{
    entry: string;
    request: PageEntryFocus;
  } | null>(null);
  const currentEntry = useRef(entry);
  const currentState = useRef(window.history.state);
  // The current entry survives a reload; the in-memory map handles visits within this document.
  const positions = useRef(
    new Map<string, number>(
      typeof window.history.state?.prizecheckScroll === "number" &&
        Number.isFinite(window.history.state.prizecheckScroll) &&
        window.history.state.prizecheckScroll >= 0
        ? [[entry, window.history.state.prizecheckScroll]]
        : []
    )
  ).current;
  const focuses = useRef(new Map<string, SavedFocus | null>()).current;
  // The layer dialog that holds an entry: the entry it sat on, and what to tell its dialog when that entry goes.
  const layers = useRef(
    new Map<
      string,
      {
        owner: string;
        onGone: (owner: string | null, jumped?: boolean) => void;
        onDemoted: () => void;
        /** Its entry is on its way out because another modal opened: the dialog carries on without one. */
        demoting?: boolean;
      }
    >()
  ).current;
  const queue = useRef<{
    ops: Op[];
    timer: ReturnType<typeof setTimeout> | null;
  }>({ ops: [], timer: null }).current;
  const inFlight = useRef<InFlight | null>(null);
  const syncLayers = () => {
    const live = new Set(layersOf(window.history.state));
    const tell: Array<() => void> = [];
    layers.forEach((layer, token) => {
      if (live.has(token)) return;
      layers.delete(token);
      tell.push(() =>
        layer.demoting ? layer.onDemoted() : layer.onGone(layer.owner, false)
      );
    });
    tell.forEach((run) => run());
  };
  const update = () => {
    setPath(window.location.pathname);
    setAddress(addressAt());
    const nextEntry = entryAt();
    setEntry(nextEntry);
    currentEntry.current = nextEntry;
    currentState.current = window.history.state;
    // Operations that run before the next render read these.
    current.current = window.location.pathname;
    currentAddress.current = addressAt();
    syncLayers();
  };
  const current = useRef(path);
  current.current = path;
  const currentAddress = useRef(address);
  currentAddress.current = address;
  const scrolls = useRef(new Map<string, number>()).current;
  const addresses = useRef(new Map<string, string>()).current;
  // Approval belongs to these exact registrations, never to an unconditional next popstate.
  const leaving = useRef<Set<RegisteredGuard> | null>(null);

  const remember = () => {
    save(scrolls, current.current, window.scrollY);
    save(addresses, current.current, currentAddress.current);
    save(positions, currentEntry.current, window.scrollY);
  };
  /** The actual push or replace of a page address (the body of `navigate`). */
  const commit = (
    kind: "push" | "replace",
    to: string,
    { overlay = false, preserveScroll = false }: NavigateOptions,
    afterLayer = false
  ) => {
    const replace = kind === "replace";
    remember();
    // A replaced entry shows another address: the control that left it is not on it.
    if (replace) focuses.delete(currentEntry.current);
    else if (!afterLayer)
      // After a layer came down, focus on its (closing) dialog is not what Back should give back: the opener saved
      // when it opened is. A plain dialog keeps today's save, which the page entry later turns into its opener.
      save(focuses, currentEntry.current, saveFocus());
    if (replace) {
      const before = window.history.state;
      const target = new URL(to, window.location.href);
      const stack = layersOf(before);
      const base = baseOf(before);
      // The page's own address change keeps the layer over it; a different page ends it.
      const keep =
        stack.length > 0 &&
        base &&
        target.pathname === window.location.pathname;
      const next = target.pathname + target.search;
      window.history.replaceState(
        {
          prizecheckEntry: currentEntry.current,
          // Normalizing an overlay address keeps ownership of its pushed entry.
          ...(overlay && before?.prizecheckOverlayParent
            ? {
                prizecheckOverlayParent: before.prizecheckOverlayParent,
                ...(before.prizecheckParentEntry
                  ? { prizecheckParentEntry: before.prizecheckParentEntry }
                  : {}),
              }
            : {}),
          ...(keep
            ? {
                prizecheckLayers: stack,
                prizecheckBase:
                  next !== addressAt() ? { ...base, address: next } : base,
              }
            : {}),
        },
        "",
        to
      );
    } else {
      const nextEntry = crypto.randomUUID();
      if (preserveScroll) save(positions, nextEntry, window.scrollY);
      window.history.pushState(
        {
          prizecheckEntry: nextEntry,
          ...(overlay
            ? {
                prizecheckOverlayParent: currentAddress.current,
                prizecheckParentEntry: currentEntry.current,
              }
            : {}),
        },
        "",
        to
      );
    }
    const target = new URL(to, window.location.href).pathname;
    // A replace can continue pending entry intent, but returning to a view ends it.
    if (!replace)
      headingEntry.current =
        !overlay && opensPage(current.current, target)
          ? {
              entry: window.history.state.prizecheckEntry,
              request: createPageEntryFocus(),
            }
          : null;
    else if (
      headingEntry.current?.entry === currentEntry.current &&
      isViewAddress(target)
    ) {
      headingEntry.current.request.state = "cancelled";
      headingEntry.current = null;
    }
    update();
  };
  /** Pushes the entry a layer owns, at the current address. */
  const pushLayer = (
    token: string,
    onGone: (owner: string | null, jumped?: boolean) => void,
    onDemoted: () => void,
    // Captured before the dialog takes focus: Back gives it back to the opener, which may be a persistent control
    // outside the page (a header button), so it is found by itself and not only inside the page.
    opener: SavedFocus | null = saveFocus()
  ) => {
    const here = currentEntry.current;
    remember();
    save(focuses, here, opener && { ...opener, outsidePage: true });
    const nextEntry = crypto.randomUUID();
    window.history.pushState(
      {
        prizecheckEntry: nextEntry,
        prizecheckLayers: [token],
        prizecheckBase: { entry: here },
      },
      "",
      currentAddress.current
    );
    save(positions, nextEntry, window.scrollY);
    headingEntry.current = null;
    layers.set(token, { owner: here, onGone, onDemoted });
    update();
  };

  /** Empties the queue. A dialog still waiting for its entry goes on without one. */
  const clearQueue = () => {
    if (queue.timer) clearTimeout(queue.timer);
    queue.timer = null;
    queue.ops.splice(0).forEach((op) => {
      if (op.k === "openLayer") op.onDemoted();
    });
  };
  /** Drops the queued entry of a dialog that closed, or gave it up, before it was made. */
  const dropQueuedLayer = (token: string): boolean => {
    const at = queue.ops.findIndex(
      (op) => op.k === "openLayer" && op.token === token
    );
    if (at < 0) return false;
    queue.ops.splice(at, 1);
    return true;
  };
  /** A traversal that is not the one this router asked for: forget everything it had planned. */
  const interrupt = () => {
    if (inFlight.current) clearTimeout(inFlight.current.timer);
    inFlight.current = null;
    clearQueue();
    leaving.current = null;
    // A demotion that never landed: the dialog goes on without an entry.
    layers.forEach((layer, token) => {
      if (layer.demoting) layers.delete(token);
    });
  };
  /** The startup tidy-up did not land: keep the entry, minus the layer. */
  const degrade = () => {
    const state = window.history.state;
    if (!layersOf(state).length) return;
    const { prizecheckLayers, ...rest } = state;
    void prizecheckLayers;
    window.history.replaceState(rest, "");
    currentState.current = window.history.state;
  };
  const issue = (
    kind: InFlight["kind"],
    delta: number,
    expect: InFlight["expect"],
    extra: Pick<InFlight, "closing" | "normalize"> = {}
  ) => {
    const flight: InFlight = {
      kind,
      expect,
      ...extra,
      timer: setTimeout(() => {
        // It never landed (nothing to go back to): give up on it, and on what waited behind it.
        if (inFlight.current !== flight) return;
        interrupt();
        if (kind === "normalize") degrade();
      }, TRAVERSAL_MS),
    };
    inFlight.current = flight;
    if (delta === -1) window.history.back();
    else window.history.go(delta);
  };
  /** Closes the routed sheet the current entry is, or replaces the address of a directly opened one. */
  const closeRoutedNow = (to: string): boolean => {
    const state = window.history.state;
    if (typeof state?.prizecheckOverlayParent === "string") {
      issue(
        "pop",
        -1,
        landsOnParent(
          state.prizecheckParentEntry ?? null,
          state.prizecheckOverlayParent
        ),
        { closing: currentEntry.current }
      );
      return false;
    }
    commit("replace", to, { preserveScroll: true });
    return true;
  };
  /** Runs the head of the queue. true: it is done; false: it started a traversal. */
  const step = (op: Op): boolean => {
    const state = window.history.state;
    const stack = layersOf(state);
    const base = baseOf(state);
    switch (op.k) {
      case "closeLayers":
      case "demote":
        queue.ops.shift();
        if (!stack.includes(op.token) || !base) return true;
        issue("pop", -1, landsOn(base.entry));
        return false;
      case "closeRouted":
        queue.ops.shift();
        return closeRoutedNow(op.to);
      case "openLayer":
        queue.ops.shift();
        // Only on the plain entry the closed layer covered, with nothing holding the page.
        if (
          stack.length ||
          typeof state?.prizecheckOverlayParent === "string" ||
          blocking()
        )
          op.onDemoted();
        else pushLayer(op.token, op.onGone, op.onDemoted, op.opener);
        return true;
      case "push":
        // The layer comes down first, so the new page lands on the one it covered and no dead entry stays behind.
        if (stack.length && base) {
          op.afterLayer = true;
          issue("pop", -1, landsOn(base.entry));
          return false;
        }
        queue.ops.shift();
        commit("push", op.to, op.options, op.afterLayer);
        return true;
      case "replace":
        queue.ops.shift();
        commit("replace", op.to, op.options);
        return true;
    }
  };
  const run = () => {
    if (queue.timer) clearTimeout(queue.timer);
    queue.timer = null;
    while (!inFlight.current && queue.ops.length) {
      // Only the last of several page links is pushed.
      const [first, second] = queue.ops;
      if (first.k === "push" && second?.k === "push") {
        // The layer's pop was asked for by the first: the last push still follows it.
        second.afterLayer ||= first.afterLayer;
        queue.ops.shift();
        continue;
      }
      if (!step(first)) return;
    }
  };
  const schedule = () => {
    if (!queue.timer && !inFlight.current)
      queue.timer = setTimeout(() => {
        queue.timer = null;
        run();
      }, 0);
  };
  const request = (op: Op) => {
    if (op.k === "closeRouted") {
      const state = window.history.state;
      // A second close of the same sheet before its Back lands (a double tap, then Escape) goes back only once.
      if (
        queue.ops.some((queued) => queued.k === "closeRouted") ||
        inFlight.current?.closing === currentEntry.current
      )
        return;
    }
    const idle = !inFlight.current && !queue.ops.length;
    const layered = layersOf(window.history.state).length > 0;
    const now =
      idle &&
      (op.k === "replace" ||
        op.k === "demote" ||
        (!layered && (op.k === "push" || op.k === "closeRouted")));
    queue.ops.push(op);
    if (now) run();
    else schedule();
  };

  useEffect(() => {
    const rememberReloadPosition = () => {
      window.history.replaceState(
        { ...window.history.state, prizecheckScroll: window.scrollY },
        ""
      );
    };
    window.addEventListener("pagehide", rememberReloadPosition);
    window.addEventListener("beforeunload", rememberReloadPosition);
    return () => {
      window.removeEventListener("pagehide", rememberReloadPosition);
      window.removeEventListener("beforeunload", rememberReloadPosition);
    };
  }, []);

  // A reload with a layer open: layers are not URL-addressable. Go back under it and show the same address and
  // scroll there, so what is left is a plain entry.
  useEffect(() => {
    const state = window.history.state;
    const base = baseOf(state);
    if (!layersOf(state).length || !base) return;
    const scroll = state.prizecheckScroll;
    issue("normalize", -1, landsOn(base.entry), {
      normalize: {
        address: addressAt(),
        scroll: typeof scroll === "number" ? scroll : null,
      },
    });
  }, []);

  useEffect(() => {
    const onPopState = () => {
      const landed = window.history.state;
      const flight = inFlight.current;
      inFlight.current = null;
      if (flight) clearTimeout(flight.timer);
      // Forward onto the entry a closed layer left, or Back onto one a page link left: not a place. Checked first:
      // nothing is judged against such an entry, neither the traversal that was expected nor the leave guard.
      const dead = layersOf(landed).some((token) => !layers.has(token));
      const ours =
        !!flight &&
        (flight.kind === "bounce" || (!dead && flight.expect(landed)));
      // Not where the router was going, or not asked for at all while it had plans: the collector's own traversal.
      if ((flight && !ours) || (!flight && (queue.ops.length || queue.timer)))
        interrupt();
      const approved = leaving.current ?? new Set<RegisteredGuard>();
      leaving.current = null;
      if (dead) {
        leaving.current = approved;
        issue("bounce", -1, () => true);
        return;
      }
      if (ours && flight.kind === "normalize") {
        const { address, scroll } = flight.normalize!;
        // The entry keeps the id the page mounted with, so this is not a navigation to anything.
        window.history.replaceState(
          {
            ...landed,
            prizecheckEntry: currentEntry.current,
            ...(scroll !== null ? { prizecheckScroll: scroll } : {}),
          },
          "",
          address
        );
        update();
        run();
        return;
      }
      const left = currentState.current;
      const leftBase = baseOf(left);
      const inLayer = layersOf(left).length > 0 && !!leftBase;
      // Back that only takes the layer away lands on the entry under it: the page is not left, so nothing asks.
      const toBase = inLayer && landed?.prizecheckEntry === leftBase.entry;
      if (
        !toBase &&
        blocking(approved) &&
        addressAt() !== currentAddress.current
      ) {
        const landedId: string | undefined = landed?.prizecheckEntry;
        if (inLayer) {
          // Off the page from a layer: its dialog goes first, then there is one plain entry to ask from.
          clearQueue();
          layers.forEach((layer, token) => {
            layers.delete(token);
            // Taken away by a jump off the page, not by a Back onto the entry under it.
            layer.onGone(layer.owner, true);
          });
          window.history.pushState(
            { prizecheckEntry: leftBase.entry },
            "",
            leftBase.address ?? currentAddress.current
          );
          update();
        } else
          window.history.pushState(
            currentState.current,
            "",
            currentAddress.current
          );
        askToLeave(() => {
          leaving.current = approved;
          issue("guard", -1, landedId ? landsOn(landedId) : () => true);
        }, approved);
        return;
      }
      remember();
      save(focuses, currentEntry.current, saveFocus());
      headingEntry.current = null;
      // What the page asked for while the layer was open is what the entry under it shows: rewrite before the
      // landed state is taken up, and change only its address.
      if (toBase && leftBase.address && addressAt() !== leftBase.address)
        window.history.replaceState({ ...landed }, "", leftBase.address);
      update();
      run();
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [scrolls]);

  const navigate = useCallback(
    (to: string, options: NavigateOptions = {}) => {
      const go = () =>
        request({
          k: options.replace ? "replace" : "push",
          to,
          options,
        });
      if (
        !options.force &&
        blocking() &&
        new URL(to, window.location.href).pathname +
          new URL(to, window.location.href).search !==
          currentAddress.current
      ) {
        askToLeave(go);
        return;
      }
      go();
    },
    [scrolls]
  );

  // The kit's layer overlays (ui/historyLayers.ts).
  useEffect(
    () =>
      installLayerRouter({
        address: () => currentAddress.current,
        entry: () => currentEntry.current,
        open: (onGone, onDemoted) => {
          // Only a single, plain dialog on a plain page that nothing is moving: everything else works as it always
          // did, without an entry.
          if (
            layers.size ||
            queue.ops.some((op) => op.k === "openLayer") ||
            typeof window.history.state?.prizecheckOverlayParent === "string" ||
            blocking()
          )
            return null;
          const token = crypto.randomUUID();
          const busy =
            layersOf(window.history.state).length ||
            inFlight.current ||
            queue.ops.length ||
            queue.timer;
          if (!busy) {
            pushLayer(token, onGone, onDemoted);
            return token;
          }
          // The one exception: the layer before it is only coming down (its close is queued or on its way). The new
          // dialog's entry follows that close; any other traversal or page change refuses it.
          const closing =
            queue.ops.every((op) => op.k === "closeLayers") &&
            (!inFlight.current ||
              (inFlight.current.kind === "pop" && !inFlight.current.closing));
          if (!closing) return null;
          queue.ops.push({
            k: "openLayer",
            token,
            onGone,
            onDemoted,
            opener: saveFocus(),
          });
          schedule();
          return token;
        },
        close: (token) => {
          if (dropQueuedLayer(token)) return;
          const layer = layers.get(token);
          if (!layer) return;
          // A demotion already on its way takes the entry away.
          if (layer.demoting) return;
          layers.delete(token);
          request({ k: "closeLayers", token });
        },
        demote: () => {
          queue.ops
            .filter((op) => op.k === "openLayer")
            .forEach((op) => {
              dropQueuedLayer(op.token);
              op.onDemoted();
            });
          layers.forEach((layer, token) => {
            if (layer.demoting) return;
            layer.demoting = true;
            request({ k: "demote", token });
          });
        },
        // The last queued page change is the one that will show (several pushes keep only the latest). A change
        // leaves the queue when it is made or when a traversal of the collector's drops everything queued.
        pending: () => {
          for (let i = queue.ops.length - 1; i >= 0; i--) {
            const op = queue.ops[i];
            if (op.k === "push" || op.k === "replace")
              return new URL(op.to, window.location.href).pathname;
          }
          return null;
        },
        layered: () => layersOf(window.history.state).length > 0,
      }),
    [scrolls]
  );

  const scrollFor = useCallback(
    (at: string) =>
      positions.get(entry) ??
      (PAGES.some((page) => page.path === at) &&
      withoutListOverlays(addresses.get(at) ?? "") ===
        withoutListOverlays(address)
        ? (scrolls.get(at) ?? 0)
        : 0),
    [scrolls, entry, address]
  );
  const closeOverlay = useCallback((to: string) => {
    if (typeof window.history.state?.prizecheckOverlayParent === "string")
      return request({ k: "closeRouted", to });
    // A directly opened sheet is only an address to replace, at once, which a leave guard still gets to hold.
    const replace = () => commit("replace", to, { preserveScroll: true });
    const target = new URL(to, window.location.href);
    if (
      blocking() &&
      target.pathname + target.search !== currentAddress.current
    )
      askToLeave(replace);
    else replace();
  }, []);
  const focusFor = useCallback(
    () =>
      headingEntry.current?.entry === entry
        ? headingEntry.current.request
        : (focuses.get(entry) ?? null),
    [entry, address]
  );
  return { path, address, entry, navigate, closeOverlay, scrollFor, focusFor };
}
