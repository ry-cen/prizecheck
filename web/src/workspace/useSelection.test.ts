// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { MovedCopies } from "./selectionModel";
import { useSelection, type SelectionState } from "./useSelection";
import type { GalleryHolding } from "../games/pokemon/workspace/collectionModel";
import { pileTile } from "./piles";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

test("a sheet action selects one viewed copy and restores the prior selection on cancel", () => {
  const holding = {
    key: "leaf:edition",
    copies: 5,
    start: 0,
    holding: { location_id: "leaf", edition_id: "edition", version: 1 },
  } as GalleryHolding;
  const holdings = [holding];
  const byKey = new Map([[holding.key, holding]]);
  let selection!: SelectionState<GalleryHolding>;
  const node = document.createElement("div");
  const root = createRoot(node);
  function Host() {
    selection = useSelection({
      holdings,
      byKey,
      status: "ready",
      scope: "all",
      mobile: true,
    });
    return null;
  }
  act(() => root.render(React.createElement(Host)));
  try {
    // Existing Select-mode selection remains intact after cancelling a shortcut.
    act(() =>
      selection.marquee({ phase: "move", additive: false, spans: [[0, 1]] })
    );
    const previous = selection.selected;
    let restore!: () => void;
    act(() => {
      restore = selection.selectForAction({ holding, ordinal: 3 });
    });
    expect(selection.summary.copies).toBe(1);
    expect(selection.selected.get(holding.key)?.runs).toEqual([[3, 4]]);
    act(() => restore());
    expect(selection.selected).toBe(previous);
    expect(selection.summary.copies).toBe(2);
    act(() => selection.clear());
    act(() => {
      restore = selection.selectForAction({ holding, ordinal: 4 });
    });
    expect(selection.summary.copies).toBe(1);
    act(() => restore());
    expect(selection.summary.copies).toBe(0);
  } finally {
    act(() => root.unmount());
  }
});

test("cancel reconciles the saved selection and focus after a complete action-error refresh", () => {
  const a = {
    key: "leaf:a",
    start: 0,
    copies: 3,
    holding: { location_id: "leaf", edition_id: "a", version: 1 },
  } as GalleryHolding;
  const b = {
    key: "leaf:b",
    start: 3,
    copies: 2,
    holding: { location_id: "leaf", edition_id: "b", version: 1 },
  } as GalleryHolding;
  let holdings = [a, b];
  let byKey = new Map(holdings.map((holding) => [holding.key, holding]));
  let selection!: SelectionState<GalleryHolding>;
  const root = createRoot(document.createElement("div"));
  function Host() {
    selection = useSelection({
      holdings,
      byKey,
      status: "ready",
      scope: "all",
      mobile: false,
    });
    return null;
  }
  act(() => root.render(React.createElement(Host)));
  try {
    // Select A and B, with B as the inspector's focus.
    act(() =>
      selection.activate(
        { holding: a, ordinal: 0, index: 0 },
        { kind: "click", toggle: false, range: false }
      )
    );
    act(() =>
      selection.activate(
        { holding: b, ordinal: 0, index: 3 },
        { kind: "click", toggle: true, range: false }
      )
    );
    let restore!: () => void;
    act(() => {
      restore = selection.selectForAction({ holding: a, ordinal: 0 });
    });
    const updated = { ...a, copies: 1, holding: { ...a.holding, version: 7 } };
    holdings = [updated];
    byKey = new Map([[updated.key, updated]]);
    act(() => root.render(React.createElement(Host)));
    // Reconciliation of the temporary selection has already settled before Cancel.
    act(() => restore());
    expect(selection.selected.has(b.key)).toBe(false);
    expect(selection.selected.get(a.key)?.version).toBe(7);
    expect(selection.summary.copies).toBe(1);
    expect(selection.inspected?.holding).toBe(updated);
    expect(selection.inspected?.ordinal).toBe(0);
  } finally {
    act(() => root.unmount());
  }
});

for (const hadCompleteSnapshot of [false, true]) {
  test.each(["loading", "partial", "error"] as const)(
    `Cancel preserves an incomplete %s selection (prior complete snapshot: ${hadCompleteSnapshot})`,
    (initialStatus) => {
      const holding = {
        key: "leaf:partial",
        start: 0,
        copies: 3,
        holding: { location_id: "leaf", edition_id: "partial", version: 1 },
      } as GalleryHolding;
      let holdings: GalleryHolding[] = [];
      let byKey = new Map<string, GalleryHolding>();
      let status: import("./galleryModel").GalleryStatus = hadCompleteSnapshot
        ? "ready"
        : "loading";
      let selection!: SelectionState<GalleryHolding>;
      const root = createRoot(document.createElement("div"));
      function Host() {
        selection = useSelection({
          holdings,
          byKey,
          status,
          scope: "all",
          mobile: false,
        });
        return null;
      }
      const render = () => act(() => root.render(React.createElement(Host)));
      render();
      try {
        holdings = [holding];
        byKey = new Map([[holding.key, holding]]);
        status = initialStatus;
        render();
        act(() =>
          selection.activate(
            { holding, ordinal: 0, index: 0 },
            { kind: "click", toggle: false, range: false }
          )
        );
        act(() =>
          selection.activate(
            { holding, ordinal: 1, index: 1 },
            { kind: "click", toggle: true, range: false }
          )
        );
        const previous = selection.selected;
        let restore!: () => void;
        act(() => {
          restore = selection.selectForAction({ holding, ordinal: 1 });
        });
        expect(selection.summary.copies).toBe(1);
        act(() => restore());
        expect(selection.selected).toBe(previous);
        expect(selection.summary.copies).toBe(2);
        expect(selection.inspected?.ordinal).toBe(1);
        status = "ready";
        render();
        expect(selection.selected).toBe(previous);
        expect(selection.summary.copies).toBe(2);
      } finally {
        act(() => root.unmount());
      }
    }
  );
}

test("completion after Cancel during refresh reconciles the inspected ordinal as well as selection", () => {
  const holding = {
    key: "leaf:refresh",
    start: 0,
    copies: 3,
    holding: { location_id: "leaf", edition_id: "refresh", version: 1 },
  } as GalleryHolding;
  let holdings = [holding];
  let byKey = new Map([[holding.key, holding]]);
  let status: import("./galleryModel").GalleryStatus = "ready";
  let selection!: SelectionState<GalleryHolding>;
  const root = createRoot(document.createElement("div"));
  function Host() {
    selection = useSelection({
      holdings,
      byKey,
      status,
      scope: "all",
      mobile: false,
    });
    return null;
  }
  const render = () => act(() => root.render(React.createElement(Host)));
  render();
  try {
    act(() =>
      selection.activate(
        { holding, ordinal: 0, index: 0 },
        { kind: "click", toggle: false, range: false }
      )
    );
    act(() =>
      selection.activate(
        { holding, ordinal: 2, index: 2 },
        { kind: "click", toggle: false, range: true }
      )
    );
    expect(selection.summary.copies).toBe(3);
    expect(selection.inspected?.ordinal).toBe(2);
    let restore!: () => void;
    act(() => {
      restore = selection.selectForAction({ holding, ordinal: 2 });
    });
    status = "loading";
    holdings = [];
    byKey = new Map();
    render();
    act(() => restore());
    expect(selection.summary.copies).toBe(3);
    const updated = {
      ...holding,
      copies: 1,
      holding: { ...holding.holding, version: 2 },
    };
    holdings = [updated];
    byKey = new Map([[updated.key, updated]]);
    status = "ready";
    render();
    expect(selection.summary.copies).toBe(1);
    expect(selection.inspected?.ordinal).toBe(0);
    expect(selection.inspected?.holding).toBe(updated);
    act(() => selection.openDetails());
    expect(selection.details?.ordinal).toBe(0);
  } finally {
    act(() => root.unmount());
  }
});

for (const changed of [false, true]) {
  test.each(["loading", "partial", "error", "ready"] as const)(
    `Cancel/complete matrix: %s gallery, inventory ${changed ? "changed" : "unchanged"}`,
    (cancelStatus) => {
      const holding = {
        key: "leaf:matrix",
        start: 0,
        copies: 3,
        holding: { location_id: "leaf", edition_id: "matrix", version: 1 },
      } as GalleryHolding;
      let holdings = [holding];
      let byKey = new Map([[holding.key, holding]]);
      let status: import("./galleryModel").GalleryStatus = "ready";
      let selection!: SelectionState<GalleryHolding>;
      const root = createRoot(document.createElement("div"));
      function Host() {
        selection = useSelection({
          holdings,
          byKey,
          status,
          scope: "all",
          mobile: false,
        });
        return null;
      }
      const render = () => act(() => root.render(React.createElement(Host)));
      render();
      try {
        act(() =>
          selection.activate(
            { holding, ordinal: 0, index: 0 },
            { kind: "click", toggle: false, range: false }
          )
        );
        act(() =>
          selection.activate(
            { holding, ordinal: 2, index: 2 },
            { kind: "click", toggle: false, range: true }
          )
        );
        const previous = selection.selected;
        let restore!: () => void;
        act(() => {
          restore = selection.selectForAction({ holding, ordinal: 2 });
        });
        const updated = changed
          ? {
              ...holding,
              copies: 1,
              holding: { ...holding.holding, version: 2 },
            }
          : holding;
        holdings = cancelStatus === "loading" ? [] : [updated];
        byKey = new Map(holdings.map((row) => [row.key, row]));
        status = cancelStatus;
        render();
        act(() => restore());
        if (cancelStatus !== "ready" || !changed) {
          expect(selection.selected).toBe(previous);
          expect(selection.inspected?.ordinal).toBe(2);
        }
        holdings = [updated];
        byKey = new Map([[updated.key, updated]]);
        status = "ready";
        render();
        expect(selection.summary.copies).toBe(changed ? 1 : 3);
        expect(selection.inspected?.ordinal).toBe(changed ? 0 : 2);
        expect(selection.selected.get(updated.key)?.version).toBe(
          changed ? 2 : 1
        );
        act(() => selection.openDetails());
        expect(selection.details?.ordinal).toBe(changed ? 0 : 2);
        if (!changed) expect(selection.selected).toBe(previous);
      } finally {
        act(() => root.unmount());
      }
    }
  );
}

/** Piles of 4, 1 and 3 copies, and a hook over them. */
function pileHost(mobile = false) {
  const quantities = { a: 4, b: 1, c: 3 };
  let start = 0;
  const holdings = Object.entries(quantities).map(([name, copies]) => {
    const entry = {
      key: name,
      start,
      copies,
      holding: { location_id: "leaf", edition_id: name, version: 1 },
      borrowed: null,
    } as unknown as GalleryHolding;
    start += copies;
    return entry;
  });
  const byKey = new Map(holdings.map((entry) => [entry.key, entry]));
  let state!: SelectionState<GalleryHolding>;
  const root = createRoot(document.createElement("div"));
  function Host() {
    state = useSelection({
      holdings,
      byKey,
      status: "ready",
      scope: "all",
      mobile,
      piles: true,
    });
    return null;
  }
  act(() => root.render(React.createElement(Host)));
  const press = (name: string, toggle = false, range = false) =>
    act(() =>
      state.activate(pileTile(byKey.get(name)!), {
        kind: "click",
        toggle,
        range,
      })
    );
  return {
    get state() {
      return state;
    },
    holding: (name: string) => byKey.get(name)!,
    press,
    space: (name: string) =>
      act(() => state.activate(pileTile(byKey.get(name)!), { kind: "space" })),
    counts: () =>
      Object.fromEntries(
        Array.from(state.selected.values(), (entry) => [entry.key, entry.count])
      ),
    close: () => act(() => root.unmount()),
  };
}

test("Space and Ctrl-click select a whole pile, finish a partly selected one, then clear it", () => {
  const host = pileHost();
  try {
    host.space("a");
    host.press("c", true);
    expect(host.counts()).toEqual({ a: 4, c: 3 });
    host.space("c");
    expect(host.counts()).toEqual({ a: 4 });
    act(() => host.state.setCopies(host.holding("a"), 1, 1, false));
    expect(host.counts()).toEqual({ a: 3 });
    host.press("a", true);
    expect(host.counts()).toEqual({ a: 4 });
    host.press("a", true);
    expect(host.counts()).toEqual({});
  } finally {
    host.close();
  }
});

test("a Shift range between piles takes both ends whole, in either direction and from a single copy", () => {
  const host = pileHost();
  try {
    host.press("a", true);
    host.press("b", false, true);
    expect(host.counts()).toEqual({ a: 4, b: 1 });
    act(() => host.state.clear());
    host.press("c", true);
    host.press("a", false, true);
    expect(host.counts()).toEqual({ a: 4, b: 1, c: 3 });
    // The range starts at a copy picked in Spread, before the layout changed.
    act(() =>
      host.state.activate(
        { holding: host.holding("a"), ordinal: 2, index: 2 },
        { kind: "click", toggle: false, range: false }
      )
    );
    expect(host.counts()).toEqual({ a: 1 });
    host.press("b", false, true);
    expect(host.counts()).toEqual({ a: 4, b: 1 });
  } finally {
    host.close();
  }
});

test("a Shift range starts at the pile whose copies were last chosen in its sheet", () => {
  const host = pileHost();
  try {
    act(() => host.state.setCopies(host.holding("a"), 1, 1, true));
    host.press("b", false, true);
    expect(host.counts()).toEqual({ a: 4, b: 1 });
  } finally {
    host.close();
  }
});

test.each([false, true])(
  "a plain press on a pile opens its details and leaves the selection alone (mobile: %s)",
  (mobile) => {
    const host = pileHost(mobile);
    try {
      act(() => host.state.setCopies(host.holding("c"), 0, 2, true));
      host.press("a");
      expect(host.state.details?.holding.key).toBe("a");
      expect(host.counts()).toEqual({ c: 2 });
      act(() => host.state.closeDetails());
      expect(host.state.details).toBeNull();
    } finally {
      host.close();
    }
  }
);

test("an action from a pile's details takes that pile's selected copies alone, and Cancel restores the rest", () => {
  const host = pileHost();
  try {
    act(() => host.state.setCopies(host.holding("a"), 1, 2, true));
    host.space("c");
    let restore!: () => void;
    act(() => {
      restore = host.state.selectForAction({
        holding: host.holding("a"),
        ordinal: 0,
      });
    });
    expect(host.counts()).toEqual({ a: 2 });
    act(() => restore());
    expect(host.counts()).toEqual({ a: 2, c: 3 });
  } finally {
    host.close();
  }
});

test("a pile's sheet and the inspected copy go with a Move that took the whole pile", () => {
  const entry = (location: string, edition: string, copies: number) =>
    ({
      key: `${location}:${edition}`,
      start: 0,
      copies,
      holding: { location_id: location, edition_id: edition, version: 1 },
      borrowed: null,
    }) as unknown as GalleryHolding;
  let state!: SelectionState<GalleryHolding>;
  const root = createRoot(document.createElement("div"));
  function Host({
    rows,
    moved,
  }: {
    rows: Map<string, GalleryHolding>;
    moved?: MovedCopies;
  }) {
    state = useSelection({
      holdings: [...rows.values()],
      byKey: rows,
      status: "ready",
      scope: "all",
      mobile: false,
      piles: true,
      moved,
    });
    return null;
  }
  const show = (rows: GalleryHolding[], moved?: MovedCopies) =>
    act(() =>
      root.render(
        React.createElement(Host, {
          rows: new Map(rows.map((row) => [row.key, row])),
          moved,
        })
      )
    );
  const box = entry("box", "a", 1);
  const other = entry("box", "b", 1);
  try {
    show([box, other]);
    act(() =>
      state.activate(pileTile(box), {
        kind: "click",
        toggle: false,
        range: false,
      })
    );
    act(() => state.setCopies(other, 0, 1, true));
    act(() => state.setCopies(box, 0, 1, true));
    show(
      [entry("tin", "a", 3), other],
      new Map([["box:a", { sent: 1, left: 0, to: "tin:a", arrived: 1 }]])
    );
    expect(state.details?.holding.key).toBe("tin:a");
    expect(state.inspected).toMatchObject({
      holding: { key: "tin:a" },
      ordinal: 2,
    });
    expect([...state.selected.keys()].sort()).toEqual(["box:b", "tin:a"]);
  } finally {
    act(() => root.unmount());
  }
});
