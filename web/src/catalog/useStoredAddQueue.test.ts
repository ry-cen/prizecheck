// @vitest-environment jsdom
import {
  Component,
  Suspense,
  act,
  createElement as h,
  startTransition,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import {
  AddQueueAccount,
  hasStoredAddQueue,
  useStoredAddQueue,
  type AddQueueSource,
  type StoredAddItem,
} from "./useStoredAddQueue";
import { pokemonAddQueue } from "./pokemonAddQueue";
import type { GameId } from "../gameScope";
import { bump } from "./addQueue";
import type { BrowseEdition } from "../catalog_browse_generated";
import { browseEditions } from "../catalog_browse_generated";
import { outcomeKind, type AddOutcome, type AddItem } from "./cardActions";
import { getLocationTree } from "../location_generated";
vi.mock("../catalog_browse_generated", () => ({ browseEditions: vi.fn() }));
vi.mock("../holdings_generated", async (original) => ({
  ...(await original<typeof import("../holdings_generated")>()),
  batchAddHoldings: vi.fn(),
}));
vi.mock("../location_generated", () => ({ getLocationTree: vi.fn() }));
const edition = {
  edition_id: "one",
  printing_id: "printing",
  name: "One",
} as BrowseEdition;
const second = { ...edition, edition_id: "two", name: "Two" };
const A2 = [{ editionId: "one", quantity: 2 }];
const AB = [...A2, { editionId: "two", quantity: 1 }];
function ok(items: readonly AddItem[], settledEarlier = false): AddOutcome {
  return {
    ok: true,
    items,
    settledEarlier,
    locationId: "box",
    path: "Box",
    copies: items.reduce((n, i) => n + i.quantity, 0),
    editions: items.length,
    ownerRevision: 1,
    undoId: "undo",
  };
}
function no(code: string, editionId: string | null = null): AddOutcome {
  const o = { ok: false as const, code, editionId, retry: false };
  o.retry = outcomeKind(o) === "unknown";
  return o;
}
let rerenderAccount: (account: string) => Promise<void>;
let queue: ReturnType<typeof useStoredAddQueue>;
async function mount(account = "a") {
  const host = document.createElement("div");
  const root = createRoot(host);
  function Probe() {
    queue = useStoredAddQueue("page", pokemonAddQueue);
    return null;
  }
  rerenderAccount = async (value) => {
    await act(async () =>
      root.render(h(AddQueueAccount.Provider, { value }, h(Probe)))
    );
  };
  await rerenderAccount(account);
  return async () => {
    await act(async () => root.unmount());
  };
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  vi.mocked(browseEditions).mockResolvedValue({
    available: true,
    editions: [edition, second],
    next_cursor: null,
  } as Awaited<ReturnType<typeof browseEditions>>);
  vi.mocked(getLocationTree).mockResolvedValue({
    locations: [{ id: "box", kind: "storage_leaf" }],
  } as Awaited<ReturnType<typeof getLocationTree>>);
});
test("T01 restores unsubmitted counts and target after remount; discard clears storage", async () => {
  let close = await mount();
  await act(async () => {
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1));
    queue.setChosen("box");
  });
  await close();
  close = await mount();
  expect(queue.queue.get("one")?.count).toBe(1);
  expect(queue.chosen).toBe("box");
  await act(async () => queue.clear());
  expect(sessionStorage.length).toBe(0);
  await close();
  close = await mount();
  expect(queue.queue.size).toBe(0);
  await close();
});
test("T02 in-flight submission restores only a notice, with later unsubmitted copies retained", async () => {
  let close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await act(async () => queue.submitting([{ editionId: "one", quantity: 1 }]));
  expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).not.toContain(
    '"one"'
  );
  await close();
  close = await mount();
  expect(queue.queue.size).toBe(0);
  expect(queue.uncertain).toBe(true);
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await close();
  close = await mount();
  expect(queue.queue.size).toBe(1);
  await act(async () => queue.dismiss());
  expect(queue.uncertain).toBe(false);
  await close();
});
test("T03 successful add clears stored submission", async () => {
  const close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await act(async () => queue.submitting([{ editionId: "one", quantity: 1 }]));
  await act(async () => queue.settle(ok([{ editionId: "one", quantity: 1 }])));
  expect(sessionStorage.length).toBe(0);
  await close();
});
test("T37 another account's data is dropped", async () => {
  let close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await close();
  close = await mount("b");
  expect(queue.queue.size).toBe(0);
  expect(sessionStorage.length).toBe(0);
  await close();
});
test("T37 corrupt data is dropped", async () => {
  sessionStorage.setItem("prizecheck:add-queue:a:page", "broken");
  const close = await mount();
  expect(queue.queue.size).toBe(0);
  expect(sessionStorage.length).toBe(0);
  await close();
});
test("T36 stale Editions and targets are dropped", async () => {
  let close = await mount();
  await act(async () => {
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1));
    queue.setChosen("box");
  });
  await close();
  vi.mocked(browseEditions).mockResolvedValue({
    available: true,
    editions: [],
    next_cursor: null,
    catalog_revision: 1,
    owner_revision: 1,
    last_success: null,
    search: {
      mode: "all",
      text: "",
      set_id: null,
      set_name: null,
      set_code: null,
      number: null,
    },
    printings: 0,
    matches: 0,
  } as Awaited<ReturnType<typeof browseEditions>>);
  vi.mocked(getLocationTree).mockResolvedValue({
    locations: [],
    owner_revision: 1,
    lent_copies: "0",
    borrowed_copies: "0",
  });
  close = await mount();
  expect(queue.queue.size).toBe(0);
  expect(queue.chosen).toBe(null);
  await close();
});
test("storage disabled still allows edits", async () => {
  const spy = vi
    .spyOn(Object.getPrototypeOf(sessionStorage), "setItem")
    .mockImplementation(() => {
      throw Error("off");
    });
  const close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  expect(queue.queue.size).toBe(1);
  await close();
  spy.mockRestore();
});
test("unsubmitted increments after an uncertain submission survive in the same page", async () => {
  let close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await act(async () => queue.submitting([{ editionId: "one", quantity: 1 }]));
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await close();
  close = await mount();
  expect(queue.queue.get("one")?.count).toBe(1);
  expect(queue.uncertain).toBe(true);
  await close();
});
test("a late success after unmount cannot rewrite a restored queue", async () => {
  let close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await act(async () => queue.submitting([{ editionId: "one", quantity: 1 }]));
  const old = queue;
  await close();
  close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await act(async () => old.settle(ok([{ editionId: "one", quantity: 1 }])));
  await close();
  close = await mount();
  expect(queue.queue.get("one")?.count).toBe(1);
  await close();
});

test("discard after a failed restore removes the draft, clears the notice and re-enables editing", async () => {
  let close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await close();
  vi.mocked(browseEditions).mockRejectedValueOnce(Error("offline"));
  close = await mount();
  expect(queue.ready).toBe(false);
  expect(queue.notice).toContain("Couldn't restore");
  await act(async () => queue.clear());
  expect(queue.notice).toBe("");
  expect(queue.ready).toBe(true);
  expect(sessionStorage.length).toBe(0);
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  expect(queue.queue.size).toBe(1);
  await close();
});
test("discard cancels an unfinished restore so a late answer cannot bring cards back", async () => {
  let close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await close();
  let finish!: (page: Awaited<ReturnType<typeof browseEditions>>) => void;
  const page = await browseEditions({});
  vi.mocked(browseEditions).mockReturnValueOnce(
    new Promise((resolve) => (finish = resolve))
  );
  close = await mount();
  await act(async () => queue.clear());
  await act(async () => finish(page));
  expect(queue.queue.size).toBe(0);
  expect(queue.ready).toBe(true);
  expect(sessionStorage.length).toBe(0);
  await close();
});

const K = "prizecheck:add-queue:a:page";
const rec = () => JSON.parse(sessionStorage.getItem(K) ?? "null");
const counts = () => Array.from(queue.queue, ([id, item]) => [id, item.count]);
const storedCounts = () =>
  rec()?.items.map((i: { editionId: string; quantity: number }) => [
    i.editionId,
    i.quantity,
  ]) ?? [];
const a = (n: number) => (n ? [["one", n]] : []);
const ab = (n = 2) => [...a(n), ["two", 1]];
async function edit(card = edition, by: 1 | -1 = 1) {
  await act(async () =>
    queue.setQueue((q) => bump(q, card.edition_id, card, by))
  );
}
async function submit(items: readonly AddItem[] = A2) {
  await act(async () => queue.submitting(items));
}
async function settle(o: AddOutcome) {
  await act(async () => queue.settle(o));
}
async function base(level: number) {
  await edit();
  await edit();
  if (level >= 1) await submit();
  if (level >= 2) await settle(no(""));
}
type Row = {
  id: string;
  level: number;
  when?: () => Promise<void>;
  q: (string | number)[][];
  saved: (string | number)[][];
  marker?: boolean;
  absent?: boolean;
};
const rows: Row[] = [
  {
    id: "T01 target restoration",
    level: 0,
    when: async () => {
      await act(async () => queue.setChosen("box"));
    },
    q: a(2),
    saved: a(2),
  },
  { id: "T02 unload in flight", level: 1, q: a(2), saved: [], marker: true },
  ...[
    "LOCATION_NOT_FOUND",
    "DUPLICATE_ADD_ITEM",
    "INVALID_QUANTITY",
    "QUANTITY_OVERFLOW",
  ].map((code) => ({
    id: `T04 definitive refusal ${code}`,
    level: 1,
    when: () => settle(no(code, code === "QUANTITY_OVERFLOW" ? "one" : null)),
    q: a(2),
    saved: a(2),
  })),
  {
    id: "T05 unavailable edition",
    level: 0,
    when: async () => {
      await edit(second);
      await submit(AB);
      await settle(no("EDITION_UNAVAILABLE", "one"));
    },
    q: [["two", 1]],
    saved: [["two", 1]],
  },
  ...[
    "",
    "HOLDING_REQUEST_FAILED",
    "INVENTORY_TEMPORARILY_UNAVAILABLE",
    "IDEMPOTENCY_KEY_REUSED",
  ].map((code) => ({
    id: `T06 uncertain failure ${code || "network"}`,
    level: 1,
    when: () => settle(no(code)),
    q: a(2),
    saved: [],
    marker: true,
  })),
  {
    id: "T07 new same-edition copy",
    level: 2,
    when: () => edit(),
    q: a(3),
    saved: a(1),
    marker: true,
  },
  {
    id: "T08 new edition",
    level: 2,
    when: () => edit(second),
    q: ab(),
    saved: [["two", 1]],
    marker: true,
  },
  {
    id: "T09 decrement then increment releases held copy",
    level: 2,
    when: async () => {
      await edit(edition, -1);
      expect(counts()).toEqual(a(1));
      expect(storedCounts()).toEqual([]);
      await edit();
    },
    q: a(2),
    saved: a(1),
    marker: true,
  },
  {
    id: "T10 successful replay",
    level: 2,
    when: async () => {
      await submit();
      await settle(ok(A2));
    },
    q: [],
    saved: [],
    absent: true,
  },
  {
    id: "T11 replay refused",
    level: 2,
    when: async () => {
      await submit();
      await settle(no("QUANTITY_OVERFLOW"));
    },
    q: a(2),
    saved: a(2),
  },
  {
    id: "T12 settled earlier preserves new edition",
    level: 2,
    when: async () => {
      await edit(second);
      await submit();
      await settle(ok(A2, true));
    },
    q: [["two", 1]],
    saved: [["two", 1]],
  },
  ...["added", "refused", "unknown"].map((kind, i) => ({
    id: `T${13 + i} replaced submission ${kind}`,
    level: 2,
    when: async () => {
      await edit(second);
      await submit();
      await submit(AB);
      await settle(
        kind === "added"
          ? ok(AB)
          : no(kind === "refused" ? "QUANTITY_OVERFLOW" : "", "two")
      );
    },
    q: kind === "added" ? [] : ab(),
    saved: kind === "refused" ? ab() : [],
    marker: kind === "unknown",
    absent: kind === "added",
  })),
  {
    id: "T16 earlier replay still unknown",
    level: 2,
    when: async () => {
      await edit(second);
      await submit();
      await settle(no(""));
    },
    q: ab(),
    saved: [["two", 1]],
    marker: true,
  },
  {
    id: "T17 outcome lost",
    level: 1,
    when: () => settle(no("REPLAY_OUTCOME_UNAVAILABLE")),
    q: a(2),
    saved: [],
    marker: true,
  },
  {
    id: "T18 lost then new edition",
    level: 1,
    when: async () => {
      await settle(no("REPLAY_OUTCOME_UNAVAILABLE"));
      await edit(second);
    },
    q: ab(),
    saved: [["two", 1]],
    marker: true,
  },
  {
    id: "T19 lost copies stay excluded after later refusal F5",
    level: 1,
    when: async () => {
      await settle(no("REPLAY_OUTCOME_UNAVAILABLE"));
      await edit(second);
      await submit(AB);
      await settle(no("QUANTITY_OVERFLOW", "two"));
    },
    q: ab(),
    saved: [["two", 1]],
    marker: true,
  },
  {
    id: "T20 lost marker survives success",
    level: 1,
    when: async () => {
      await settle(no("REPLAY_OUTCOME_UNAVAILABLE"));
      await submit();
      await settle(ok(A2));
    },
    q: [],
    saved: [],
    marker: true,
  },
  {
    id: "T21 earlier replay lost",
    level: 2,
    when: async () => {
      await edit(second);
      await submit();
      await settle(no("REPLAY_OUTCOME_UNAVAILABLE"));
    },
    q: ab(),
    saved: [["two", 1]],
    marker: true,
  },
  {
    id: "T22 clear lost then new copy",
    level: 1,
    when: async () => {
      await settle(no("REPLAY_OUTCOME_UNAVAILABLE"));
      await act(async () => queue.clear());
      await edit();
    },
    q: a(1),
    saved: a(1),
    marker: true,
  },
  {
    id: "T23 clear unsubmitted",
    level: 0,
    when: async () => {
      await act(async () => queue.clear());
    },
    q: [],
    saved: [],
    absent: true,
  },
  {
    id: "T24 clear unknown then new copy",
    level: 2,
    when: async () => {
      await act(async () => queue.clear());
      expect(counts()).toEqual([]);
      expect(storedCounts()).toEqual([]);
      expect(rec().uncertain).toBe(true);
      await edit();
    },
    q: a(1),
    saved: a(1),
    marker: true,
  },
  ...[
    ok(A2),
    no("QUANTITY_OVERFLOW"),
    no(""),
    no("REPLAY_OUTCOME_UNAVAILABLE"),
  ].map((o, i) => ({
    id: `T25 clear during send ${i}`,
    level: 1,
    when: async () => {
      await act(async () => queue.clear());
      await settle(o);
    },
    q: [],
    saved: [],
    marker: i >= 2,
    absent: i < 2,
  })),
  {
    id: "T38 settledEarlier still subtracts requeued copies",
    level: 2,
    when: async () => {
      await act(async () => queue.clear());
      await edit();
      await submit();
      await settle(ok(A2, true));
    },
    q: [],
    saved: [],
    absent: true,
  },
];
test.each(rows.map((row) => [row.id, row] as const))(
  "%s",
  async (_name, row) => {
    let close = await mount();
    try {
      await base(row.level);
      await row.when?.();
      expect(counts()).toEqual(row.q);
      expect(storedCounts()).toEqual(row.saved);
      if (row.absent) expect(rec()).toBe(null);
      else expect(rec().uncertain).toBe(row.marker ?? false);
      if (row.id.startsWith("T01")) expect(rec().target).toBe("box");
      await close();
      close = await mount();
      expect(counts()).toEqual(row.saved);
      expect(queue.uncertain).toBe(row.marker ?? false);
      if (row.id.startsWith("T01")) expect(queue.chosen).toBe("box");
    } finally {
      await close();
    }
  }
);
function preset(marker = true) {
  sessionStorage.setItem(
    K,
    JSON.stringify({
      items: [{ editionId: "one", printingId: "printing", quantity: 1 }],
      target: null,
      uncertain: marker,
    })
  );
}
function deferredPage() {
  let resolve!: (page: Awaited<ReturnType<typeof browseEditions>>) => void;
  const promise = new Promise<Awaited<ReturnType<typeof browseEditions>>>(
    (r) => (resolve = r)
  );
  return { promise, resolve };
}
const restoredPage = () =>
  ({
    available: true,
    editions: [edition, second],
    next_cursor: null,
  }) as Awaited<ReturnType<typeof browseEditions>>;
test("T26 dismiss restored marker retains cards", async () => {
  preset();
  let close = await mount();
  expect(queue.uncertain).toBe(true);
  expect(storedCounts()).toEqual(a(1));
  await act(async () => queue.dismiss());
  expect(storedCounts()).toEqual(a(1));
  expect(rec().uncertain).toBe(false);
  await close();
  close = await mount();
  expect(counts()).toEqual(a(1));
  expect(queue.uncertain).toBe(false);
  await close();
});
test("T27 dismiss does not remove an open submission marker", async () => {
  preset();
  let close = await mount();
  await submit([{ editionId: "one", quantity: 1 }]);
  await act(async () => queue.dismiss());
  expect(queue.uncertain).toBe(false);
  expect(storedCounts()).toEqual([]);
  expect(rec().uncertain).toBe(true);
  await settle(ok([{ editionId: "one", quantity: 1 }]));
  expect(rec()).toBe(null);
  expect(counts()).toEqual([]);
  await close();
  close = await mount();
  expect(queue.uncertain).toBe(false);
  expect(counts()).toEqual([]);
  await close();
});
test("T28 dismiss during pending restore preserves stored cards F4", async () => {
  preset();
  const d = deferredPage();
  vi.mocked(browseEditions).mockReturnValueOnce(d.promise);
  let close = await mount();
  await act(async () => queue.dismiss());
  expect(storedCounts()).toEqual(a(1));
  expect(rec().uncertain).toBe(false);
  await act(async () => d.resolve(restoredPage()));
  expect(counts()).toEqual(a(1));
  await close();
  close = await mount();
  expect(counts()).toEqual(a(1));
  expect(queue.uncertain).toBe(false);
  await close();
});
test("T29 dismiss after failed restore preserves draft and ignores edits", async () => {
  preset();
  vi.mocked(browseEditions).mockRejectedValueOnce(Error("offline"));
  let close = await mount();
  await act(async () => queue.dismiss());
  await edit(second);
  expect(queue.restoreFailed).toBe(true);
  expect(counts()).toEqual([]);
  expect(storedCounts()).toEqual(a(1));
  expect(rec().uncertain).toBe(false);
  await close();
  close = await mount();
  expect(counts()).toEqual(a(1));
  expect(queue.uncertain).toBe(false);
  await close();
});
test("T30 clear after failed restore keeps marker", async () => {
  preset();
  vi.mocked(browseEditions).mockRejectedValueOnce(Error("offline"));
  let close = await mount();
  await act(async () => queue.clear());
  expect(queue.ready).toBe(true);
  expect(queue.notice).toBe("");
  expect(queue.uncertain).toBe(true);
  expect(storedCounts()).toEqual([]);
  expect(rec().uncertain).toBe(true);
  await close();
  close = await mount();
  expect(counts()).toEqual([]);
  expect(queue.uncertain).toBe(true);
  await close();
});
test("T31 edits during pending restoration are ignored", async () => {
  preset(false);
  const d = deferredPage();
  vi.mocked(browseEditions).mockReturnValueOnce(d.promise);
  let close = await mount();
  await edit(second);
  await act(async () => queue.setChosen("box"));
  expect(storedCounts()).toEqual(a(1));
  expect(rec().target).toBe(null);
  await act(async () => d.resolve(restoredPage()));
  expect(counts()).toEqual(a(1));
  expect(queue.chosen).toBe(null);
  await close();
  close = await mount();
  expect(counts()).toEqual(a(1));
  expect(queue.uncertain).toBe(false);
  await close();
});
test.each([ok(A2), no("QUANTITY_OVERFLOW"), no("REPLAY_OUTCOME_UNAVAILABLE")])(
  "T32 late settle after unmount ignored %j",
  async (outcome) => {
    let close = await mount();
    await base(1);
    const old = queue;
    await close();
    close = await mount();
    await edit();
    const before = sessionStorage.getItem(K);
    await act(async () => old.settle(outcome));
    expect(counts()).toEqual(a(1));
    expect(sessionStorage.getItem(K)).toBe(before);
    await close();
    close = await mount();
    expect(counts()).toEqual(a(1));
    expect(queue.uncertain).toBe(true);
    await close();
  }
);
test("T33 late settle after account switch ignored", async () => {
  const close = await mount();
  await base(1);
  const old = queue;
  await rerenderAccount("b");
  await act(async () => old.settle(no("QUANTITY_OVERFLOW")));
  expect(counts()).toEqual([]);
  expect(
    Object.keys(sessionStorage).some((k) =>
      k.startsWith("prizecheck:add-queue:a:")
    )
  ).toBe(false);
  await close();
});
test("T33b a to b to a never revives old handles", async () => {
  let close = await mount();
  await base(1);
  const old = queue;
  await rerenderAccount("b");
  await rerenderAccount("a");
  await edit(second);
  const before = sessionStorage.getItem(K);
  await act(async () => {
    old.settle(no("QUANTITY_OVERFLOW"));
    old.setQueue((q) => bump(q, edition.edition_id, edition, 1));
    old.clear();
  });
  expect(counts()).toEqual([["two", 1]]);
  expect(sessionStorage.getItem(K)).toBe(before);
  await close();
  close = await mount();
  expect(counts()).toEqual([["two", 1]]);
  expect(queue.uncertain).toBe(false);
  await close();
});
test.each([34, 35])(
  "T%d failed storage overwrite removes stale draft",
  async (id) => {
    let close = await mount();
    await base(0);
    const spy = vi
      .spyOn(Object.getPrototypeOf(sessionStorage), "setItem")
      .mockImplementation(() => {
        throw Error("full");
      });
    try {
      if (id === 34) await edit();
      else await submit();
      expect(counts()).toEqual(a(id === 34 ? 3 : 2));
      expect(rec()).toBe(null);
    } finally {
      spy.mockRestore();
    }
    await close();
    close = await mount();
    expect(counts()).toEqual([]);
    expect(queue.uncertain).toBe(false);
    await close();
  }
);

test("pending immutable command and visible copies survive reload", async () => {
  const command = {
    locationId: "box",
    path: "Box",
    key: "original-key",
    items: A2,
  };
  let close = await mount();
  await edit();
  await edit();
  await act(async () => queue.submitting(A2, command));
  await settle(no(""));
  expect(rec().pending).toEqual(command);
  expect(storedCounts()).toEqual(a(2));
  await close();
  close = await mount();
  expect(counts()).toEqual(a(2));
  expect(queue.pending.current).toEqual(command);
  expect(queue.uncertain).toBe(false);
  await edit(second);
  await settle(ok(A2, true));
  expect(counts()).toEqual([["two", 1]]);
  await close();
});

test.each([false, true])(
  "reload replays original key exactly once (committed=%s)",
  async (committed) => {
    const { addCards } = await import("./cardActions");
    const { batchAddHoldings } = await import("../holdings_generated");
    const send = vi.mocked(batchAddHoldings);
    const keys = new Set<string>();
    let copies = 0;
    let loseResponse = true;
    send.mockImplementation(async (request) => {
      if (!loseResponse || committed) {
        if (!keys.has(request.idempotency_key)) {
          keys.add(request.idempotency_key);
          copies += Number(request.items[0].quantity);
        }
      }
      if (loseResponse) throw Error("response lost");
      return {
        copy_count: "2",
        edition_count: 1,
        owner_revision: 2,
        undo_id: "undo",
        location_id: "box",
      };
    });
    let close = await mount();
    await edit();
    await edit();
    await act(async () =>
      queue.settle(
        await addCards(
          "box",
          "Original Box",
          A2,
          queue.pending,
          queue.submitting
        )
      )
    );
    const key = rec().pending.key;
    await close();
    close = await mount();
    await edit(second);
    loseResponse = false;
    await act(async () =>
      queue.settle(
        await addCards(
          "different-box",
          "Different Box",
          AB,
          queue.pending,
          queue.submitting
        )
      )
    );
    expect(copies).toBe(2);
    expect(send.mock.lastCall?.[0]).toMatchObject({
      location_id: "box",
      idempotency_key: key,
    });
    expect(counts()).toEqual([["two", 1]]);
    expect(queue.pending.current).toBe(null);
    await close();
  }
);

test("a missing original Location never changes the replay command", async () => {
  const command = {
    locationId: "missing",
    path: "Old Box",
    key: "original",
    items: A2,
  };
  let close = await mount();
  await edit();
  await edit();
  await act(async () => {
    queue.setChosen("missing");
    queue.submitting(A2, command);
  });
  await close();
  vi.mocked(getLocationTree).mockResolvedValueOnce({
    locations: [],
    owner_revision: 1,
    lent_copies: "0",
    borrowed_copies: "0",
  });
  close = await mount();
  expect(queue.pending.current).toEqual(command);
  expect(queue.chosen).toBe("missing");
  expect(counts()).toEqual(a(2));
  await close();
});
test("storage read errors leave Add usable in memory", async () => {
  const spy = vi
    .spyOn(Object.getPrototypeOf(sessionStorage), "getItem")
    .mockImplementation(() => {
      throw Error("disabled");
    });
  const close = await mount();
  await edit();
  expect(counts()).toEqual(a(1));
  await close();
  spy.mockRestore();
});

test("Discard abandons a persisted pending command after failed restoration and retains the warning", async () => {
  const { addCards } = await import("./cardActions");
  const { batchAddHoldings } = await import("../holdings_generated");
  const send = vi.mocked(batchAddHoldings);
  send.mockReset().mockRejectedValueOnce(Error("never committed"));
  let close = await mount();
  await edit();
  await edit();
  await act(async () =>
    queue.settle(
      await addCards("box", "Box", A2, queue.pending, queue.submitting)
    )
  );
  const abandonedKey = rec().pending.key;
  await close();
  vi.mocked(browseEditions).mockRejectedValueOnce(Error("restore offline"));
  close = await mount();
  expect(queue.restoreFailed).toBe(true);
  expect(queue.pending.current?.key).toBe(abandonedKey);
  await act(async () => queue.clear());
  expect(queue.pending.current).toBe(null);
  expect(rec().pending).toBe(null);
  expect(queue.uncertain).toBe(true);
  await close();
  close = await mount();
  expect(queue.uncertain).toBe(true);
  expect(queue.pending.current).toBe(null);
  await edit(second);
  await act(async () => queue.setChosen("different-box"));
  send.mockClear().mockResolvedValueOnce({
    copy_count: "1",
    edition_count: 1,
    owner_revision: 2,
    undo_id: "undo",
    location_id: "different-box",
  });
  await act(async () =>
    queue.settle(
      await addCards(
        "different-box",
        "Different Box",
        [{ editionId: "two", quantity: 1 }],
        queue.pending,
        queue.submitting
      )
    )
  );
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.lastCall?.[0]).toMatchObject({
    location_id: "different-box",
    items: [{ edition_id: "two", quantity: "1" }],
  });
  expect(send.mock.lastCall?.[0].idempotency_key).not.toBe(abandonedKey);
  expect(counts()).toEqual([]);
  expect(queue.uncertain).toBe(true);
  await close();
});

test.each([false, 0, "", [], { key: "partial" }])(
  "malformed pending %j is dropped and Add remains usable",
  async (pending) => {
    preset(false);
    sessionStorage.setItem(K, JSON.stringify({ ...rec(), pending }));
    const close = await mount();
    expect(queue.pending.current).toBe(null);
    expect(rec()).toBe(null);
    const { addCards } = await import("./cardActions");
    const { batchAddHoldings } = await import("../holdings_generated");
    const send = vi.mocked(batchAddHoldings);
    send.mockReset().mockResolvedValueOnce({
      copy_count: "1",
      edition_count: 1,
      owner_revision: 2,
      undo_id: "undo",
      location_id: "box",
    });
    await edit(second);
    await act(async () =>
      queue.settle(
        await addCards(
          "box",
          "Box",
          [{ editionId: "two", quantity: 1 }],
          queue.pending,
          queue.submitting
        )
      )
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(counts()).toEqual([]);
    await close();
  }
);

test.each(
  ["discarded", "unavailable", "legacy"].flatMap((origin) =>
    ["added", "refused", "lost"].flatMap((terminal) =>
      [false, true].map((reload) => ({ origin, terminal, reload }))
    )
  )
)(
  "independent warning survives $origin → B → $terminal (reload=$reload)",
  async ({ origin, terminal, reload }) => {
    const { addCards } = await import("./cardActions");
    const { batchAddHoldings, HoldingError } =
      await import("../holdings_generated");
    const send = vi.mocked(batchAddHoldings);
    send.mockReset();
    const committed = new Set<string>();
    if (origin !== "legacy")
      send.mockImplementationOnce(async (request) => {
        committed.add(request.idempotency_key);
        throw Error("A committed, response lost");
      });
    let close = await mount();
    const remount = async () => {
      if (reload) {
        await close();
        close = await mount();
      }
    };
    const submit = async (items: readonly AddItem[]) =>
      act(async () =>
        queue.settle(
          await addCards("box", "Box", items, queue.pending, queue.submitting)
        )
      );
    if (origin === "legacy") {
      await close();
      preset();
      close = await mount();
      await act(async () => queue.clear());
    } else {
      await edit();
      await edit();
      await submit(A2);
      expect(committed.size).toBe(1);
      expect(queue.uncertain).toBe(false);
      await remount();
      expect(queue.pending.current).not.toBe(null);
      if (origin === "unavailable") {
        send.mockRejectedValueOnce(
          new HoldingError(409, "REPLAY_OUTCOME_UNAVAILABLE", null)
        );
        await submit(A2);
        await remount();
      }
      await act(async () => queue.clear());
    }
    expect(queue.uncertain).toBe(true);
    await remount();
    expect(queue.uncertain).toBe(true);
    await edit(second);
    await remount();
    expect(queue.uncertain).toBe(true);
    const b = [{ editionId: "two", quantity: 1 }];
    send.mockRejectedValueOnce(Error("B response lost"));
    await submit(b);
    const bKey = queue.pending.current?.key;
    expect(bKey).toBeTruthy();
    expect(queue.uncertain).toBe(true);
    await remount();
    expect(queue.uncertain).toBe(true);
    expect(queue.pending.current?.key).toBe(bKey);
    if (terminal === "added")
      send.mockResolvedValueOnce({
        copy_count: "1",
        edition_count: 1,
        owner_revision: 3,
        undo_id: "undo-b",
        location_id: "box",
      });
    else
      send.mockRejectedValueOnce(
        new HoldingError(
          terminal === "lost" ? 409 : 422,
          terminal === "lost"
            ? "REPLAY_OUTCOME_UNAVAILABLE"
            : "QUANTITY_OVERFLOW",
          null
        )
      );
    await submit(b);
    expect(queue.pending.current).toBe(null);
    expect(queue.uncertain).toBe(true);
    expect(rec()).not.toBe(null);
    await remount();
    expect(queue.uncertain).toBe(true);
    // Dismiss is the only UI action that acknowledges this independent warning.
    await act(async () => queue.dismiss());
    expect(queue.uncertain).toBe(false);
    await close();
    close = await mount();
    expect(queue.uncertain).toBe(false);
    await close();
  }
);

test("Dismiss acknowledges an earlier warning without abandoning the current replay command", async () => {
  let close = await mount();
  const a = { locationId: "box", path: "Box", key: "a", items: A2 };
  await edit();
  await edit();
  await act(async () => queue.submitting(A2, a));
  await settle(no(""));
  await act(async () => queue.clear());
  await edit(second);
  const b = {
    locationId: "box",
    path: "Box",
    key: "b",
    items: [{ editionId: "two", quantity: 1 }],
  };
  await act(async () => queue.submitting(b.items, b));
  await settle(no(""));
  await act(async () => queue.dismiss());
  expect(queue.uncertain).toBe(false);
  expect(queue.pending.current).toEqual(b);
  await close();
  close = await mount();
  expect(queue.uncertain).toBe(false);
  expect(queue.pending.current).toEqual(b);
  await act(async () => queue.submitting(b.items, b));
  await settle(no("REPLAY_OUTCOME_UNAVAILABLE"));
  expect(queue.uncertain).toBe(true);
  await act(async () => queue.dismiss());
  await close();
  close = await mount();
  expect(queue.uncertain).toBe(false);
  await close();
});

test("clear Undo restores exact counts and destination in storage and expires on newer work", async () => {
  let close = await mount();
  await act(async () => {
    queue.setQueue((q) =>
      bump(
        bump(
          bump(q, edition.edition_id, edition, 1),
          edition.edition_id,
          edition,
          1
        ),
        second.edition_id,
        second,
        1
      )
    );
    queue.setChosen("box");
  });
  let undo: (() => boolean) | null = null;
  await act(async () => {
    undo = queue.clearUndo();
  });
  expect(queue.queue.size).toBe(0);
  expect(sessionStorage.length).toBe(0);
  await act(async () => {
    expect(undo!()).toBe(true);
  });
  await close();
  close = await mount();
  expect(queue.queue.get("one")?.count).toBe(2);
  expect(queue.queue.get("two")?.count).toBe(1);
  expect(queue.chosen).toBe("box");
  await act(async () => {
    undo = queue.clearUndo();
    queue.setChosen("elsewhere");
  });
  expect(undo!()).toBe(false);
  await act(async () => {
    queue.setQueue((q) => bump(q, second.edition_id, second, 1));
    undo = queue.clearUndo();
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1));
  });
  expect(undo!()).toBe(false);
  expect(queue.queue.has("two")).toBe(false);
  await close();
});

test("clear does not offer recovery or replay an uncertain submission", async () => {
  const close = await mount();
  await act(async () => {
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1));
    queue.submitting([{ editionId: "one", quantity: 1 }], {
      key: "pending",
      locationId: "box",
      path: "Box",
      items: [{ editionId: "one", quantity: 1 }],
    });
  });
  await act(async () => {
    expect(queue.clearUndo()).toBeNull();
  });
  expect(queue.pending.current).toBeNull();
  expect(queue.queue.size).toBe(0);
  expect(queue.uncertain).toBe(true);
  await close();
});

test("S7 clearUndo works when destructured", async () => {
  const close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  const { clearUndo } = queue;
  let restore: (() => boolean) | null = null;
  await act(async () => {
    restore = clearUndo();
  });
  await act(async () => {
    expect(restore!()).toBe(true);
  });
  await close();
});
test("S6 restore after unmount is refused", async () => {
  const close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  let restore: (() => boolean) | null = null;
  await act(async () => {
    restore = queue.clearUndo();
  });
  await close();
  expect(restore!()).toBe(false);
});
test("S5 Clear without Undo stays empty after remount", async () => {
  let close = await mount();
  await act(async () =>
    queue.setQueue((q) => bump(q, edition.edition_id, edition, 1))
  );
  await act(async () => queue.clearUndo());
  await close();
  close = await mount();
  expect(queue.queue.size).toBe(0);
  await close();
});
test.each(["pending", "open", "marker", "lost", "lostEarlier"])(
  "S4 %s Clear retains existing abandonment semantics",
  async (kind) => {
    if (kind === "marker")
      sessionStorage.setItem(
        "prizecheck:add-queue:a:page",
        JSON.stringify({ items: [], target: null, uncertain: true })
      );
    const close = await mount();
    await act(async () => {
      queue.setQueue((q) => bump(q, edition.edition_id, edition, 1));
      if (kind === "pending")
        queue.submitting([{ editionId: "one", quantity: 1 }], {
          key: "key",
          locationId: "box",
          path: "Box",
          items: [{ editionId: "one", quantity: 1 }],
        });
      if (kind === "open" || kind === "lost" || kind === "lostEarlier")
        queue.submitting([{ editionId: "one", quantity: 1 }]);
      if (kind === "lost" || kind === "lostEarlier")
        queue.settle(no("REPLAY_OUTCOME_UNAVAILABLE"));
      if (kind === "lostEarlier") {
        queue.setQueue(() => new Map());
        queue.setQueue((q) => bump(q, edition.edition_id, edition, 1));
      }
      expect(queue.clearUndo()).toBeNull();
    });
    expect(queue.queue.size).toBe(0);
    expect(queue.pending.current).toBeNull();
    if (kind !== "open") expect(queue.uncertain).toBe(true);
    await close();
  }
);

test("S1 Clear restores editions, finishes, counts and the stored destination exactly", async () => {
  const normal = { ...edition, descriptor: { type: "normal" } },
    foil = { ...second, descriptor: { type: "reverse_holo" } };
  vi.mocked(browseEditions).mockResolvedValue({
    available: true,
    catalog_revision: 1,
    owner_revision: 1,
    last_success: null,
    search: {
      mode: "all",
      text: "",
      set_id: null,
      set_name: null,
      set_code: null,
      number: null,
    },
    printings: 2,
    matches: 2,
    editions: [normal, foil],
    next_cursor: null,
  });
  let close = await mount();
  await act(async () => {
    queue.setQueue((q) =>
      bump(
        bump(
          bump(q, normal.edition_id, normal, 1),
          normal.edition_id,
          normal,
          1
        ),
        foil.edition_id,
        foil,
        1
      )
    );
    queue.setChosen("box");
  });
  const before = [...queue.queue];
  const stored = sessionStorage.getItem("prizecheck:add-queue:a:page");
  let restore: (() => boolean) | null = null;
  await act(async () => {
    restore = queue.clearUndo();
  });
  await act(async () => {
    expect(restore!()).toBe(true);
  });
  expect([...queue.queue]).toEqual(before);
  expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).toBe(stored);
  await close();
  close = await mount();
  expect([...queue.queue]).toEqual(before);
  expect(queue.chosen).toBe("box");
  await close();
});

/** Another game's readers: Riftbound's Catalog keeps "rift-1" and "rift-2", and its one Storage Leaf is "rift-box". */
type RiftEdition = { id: string; printingId: string };
const riftEditions = vi.fn(
  async (items: readonly StoredAddItem[]) =>
    new Map(
      items
        .filter((item) => item.editionId !== "rift-gone")
        .map((item) => [
          item.editionId,
          { id: item.editionId, printingId: item.printingId },
        ])
    )
);
const riftDestination = vi.fn(async (id: string) => id === "rift-box");
const riftbound: AddQueueSource<RiftEdition> = {
  game: "riftbound",
  editions: riftEditions,
  destination: riftDestination,
  printingId: (edition) => edition.printingId,
};
const sourceFor = (game: GameId) =>
  game === "pokemon" ? pokemonAddQueue : riftbound;

test("a saved Riftbound draft restores through Riftbound's readers alone, with its count and Location", async () => {
  const stored = {
    items: [
      { editionId: "rift-1", printingId: "rift-p", quantity: 2 },
      { editionId: "rift-gone", printingId: "rift-q", quantity: 1 },
    ],
    target: "rift-box",
    uncertain: false,
  };
  const key = "prizecheck:riftbound:add-queue:a:page";
  sessionStorage.setItem(key, JSON.stringify(stored));
  sessionStorage.setItem("prizecheck:add-queue:a:page", pokemonDraft);
  vi.mocked(browseEditions).mockClear();
  vi.mocked(getLocationTree).mockClear();
  riftEditions.mockClear();
  riftDestination.mockClear();
  const host = document.createElement("div");
  const root = createRoot(host);
  let rift!: ReturnType<typeof useStoredAddQueue<RiftEdition>>;
  function Probe() {
    rift = useStoredAddQueue("page", riftbound);
    return null;
  }
  await act(async () =>
    root.render(h(AddQueueAccount.Provider, { value: "a" }, h(Probe)))
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(browseEditions).not.toHaveBeenCalled();
  expect(getLocationTree).not.toHaveBeenCalled();
  expect(riftDestination).toHaveBeenCalledWith("rift-box", expect.anything());
  expect(riftEditions.mock.calls[0][0]).toEqual(stored.items);
  expect(rift.ready).toBe(true);
  expect(Array.from(rift.queue, ([id, q]) => [id, q.count])).toEqual([
    ["rift-1", 2],
  ]);
  expect(rift.chosen).toBe("rift-box");
  expect(rift.notice).toBe(
    "Some queued cards or the Location are no longer available."
  );
  // The restored queue is stored again under Riftbound's key, without the Edition the Catalog no longer has.
  expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject({
    items: [{ editionId: "rift-1", printingId: "rift-p", quantity: 2 }],
    target: "rift-box",
  });
  expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).toBe(
    pokemonDraft
  );
  await act(async () => root.unmount());
});

test("a Riftbound restore that can't read its Catalog keeps the draft and offers Discard", async () => {
  const key = "prizecheck:riftbound:add-queue:a:page";
  sessionStorage.setItem(key, riftboundDraft);
  riftEditions.mockRejectedValueOnce(new Error("offline"));
  const root = createRoot(document.createElement("div"));
  let rift!: ReturnType<typeof useStoredAddQueue<RiftEdition>>;
  function Probe() {
    rift = useStoredAddQueue("page", riftbound);
    return null;
  }
  await act(async () =>
    root.render(h(AddQueueAccount.Provider, { value: "a" }, h(Probe)))
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  expect(rift.restoreFailed).toBe(true);
  expect(rift.notice).toBe("Couldn't restore your queue. Reload to try again.");
  expect(sessionStorage.getItem(key)).toBe(riftboundDraft);
  await act(async () => rift.clear());
  expect(sessionStorage.getItem(key)).toBeNull();
  await act(async () => root.unmount());
});

// One game per hook instance: a switch is a keyed remount (see useFixedGame).
let caught: Error | null = null;
class Boundary extends Component<
  { children?: ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    caught = error;
    return { error };
  }
  render() {
    return this.state.error ? null : this.props.children;
  }
}
let held: Promise<void> | null = null;
let releaseHeld: () => void = () => {};
let suspendedRenders = 0;
function Gate({ game }: { game: GameId }) {
  if (game === "riftbound" && held) {
    suspendedRenders++;
    throw held;
  }
  return null;
}
let committedQueues: { game: GameId; ready: boolean }[] = [];
function QueueOwner({ game }: { game: GameId }) {
  const q = useStoredAddQueue<unknown>("page", sourceFor(game));
  useLayoutEffect(() => {
    committedQueues.push({ game, ready: q.ready });
  });
  return null;
}
function mountSwitchable(mode: "keyed" | "unkeyed", gated: boolean) {
  let setGame!: (g: GameId) => void;
  function App() {
    const [game, set] = useState<GameId>("pokemon");
    setGame = set;
    return h(
      AddQueueAccount.Provider,
      { value: "a" },
      h(
        Boundary,
        null,
        h(
          Suspense,
          { fallback: null },
          h(QueueOwner, mode === "keyed" ? { key: game, game } : { game }),
          gated ? h(Gate, { game }) : null
        )
      )
    );
  }
  const root = createRoot(document.createElement("div"));
  return {
    mount: () => act(async () => root.render(h(App))),
    switchTo: async (g: GameId, transition = false) => {
      if (transition) act(() => startTransition(() => setGame(g)));
      else await act(async () => setGame(g));
    },
    unmount: () => act(async () => root.unmount()),
  };
}
const pokemonDraft = JSON.stringify({
  items: [{ editionId: "one", printingId: "printing", quantity: 2 }],
  target: null,
  uncertain: false,
});
const riftboundDraft = JSON.stringify({
  items: [{ editionId: "rift-1", printingId: "rift-p", quantity: 1 }],
  target: "rift-box",
  uncertain: false,
});
const pause = (ms = 50) => new Promise((r) => setTimeout(r, ms));

test("R2-1b a keyed switch from Pokémon to Riftbound restores each game's draft through its own readers", async () => {
  caught = null;
  vi.mocked(browseEditions).mockClear();
  vi.mocked(getLocationTree).mockClear();
  riftEditions.mockClear();
  sessionStorage.setItem("prizecheck:add-queue:a:page", pokemonDraft);
  sessionStorage.setItem(
    "prizecheck:riftbound:add-queue:a:page",
    riftboundDraft
  );
  const view = mountSwitchable("keyed", false);
  await view.mount();
  await pause();
  const pokemonCalls = vi.mocked(browseEditions).mock.calls.length;
  expect(pokemonCalls).toBeGreaterThan(0);
  expect(riftEditions).not.toHaveBeenCalled();
  await view.switchTo("riftbound");
  await pause();
  const printings = vi
    .mocked(browseEditions)
    .mock.calls.map(
      ([filter]) => (filter as { printing_id: string }).printing_id
    );
  expect(printings).toHaveLength(pokemonCalls);
  expect(new Set(printings)).toEqual(new Set(["printing"]));
  expect(riftEditions.mock.calls.map(([items]) => items)).toEqual([
    JSON.parse(riftboundDraft).items,
  ]);
  expect(committedQueues.at(-1)).toEqual({ game: "riftbound", ready: true });
  await view.unmount();
  expect(
    JSON.parse(sessionStorage.getItem("prizecheck:riftbound:add-queue:a:page")!)
  ).toMatchObject(JSON.parse(riftboundDraft));
});

test.each(["keyed", "unkeyed"] as const)(
  "R3-4 a Pokémon restore that resolves during a suspended switch still makes the visible queue ready (%s)",
  async (mode) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    caught = null;
    committedQueues = [];
    suspendedRenders = 0;
    vi.mocked(browseEditions).mockReset();
    let resolveBrowse!: (v: Awaited<ReturnType<typeof browseEditions>>) => void;
    vi.mocked(browseEditions).mockImplementation(
      () => new Promise((r) => (resolveBrowse = r))
    );
    sessionStorage.setItem("prizecheck:add-queue:a:page", pokemonDraft);
    const view = mountSwitchable(mode, true);
    await view.mount();
    await pause();
    held = new Promise<void>((resolve) => {
      releaseHeld = () => {
        held = null;
        resolve();
      };
    });
    await view.switchTo("riftbound", true);
    await pause();
    if (mode === "keyed") expect(suspendedRenders).toBeGreaterThan(0);
    else expect(caught).not.toBeNull();
    resolveBrowse({
      available: true,
      editions: [edition],
      next_cursor: null,
    } as unknown as Awaited<ReturnType<typeof browseEditions>>);
    await pause();
    if (mode === "keyed") {
      expect(
        committedQueues.filter((c) => c.game === "pokemon").at(-1)?.ready
      ).toBe(true);
    } else {
      expect((caught as Error | null)?.message).toContain("useStoredAddQueue");
      expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).toBe(
        pokemonDraft
      );
      expect(
        sessionStorage.getItem("prizecheck:riftbound:add-queue:a:page")
      ).toBeNull();
    }
    releaseHeld();
    await pause();
    await view.unmount();
    vi.mocked(browseEditions).mockReset();
  }
);

test("A-1 hasStoredAddQueue discards only its own game's unreadable draft", () => {
  sessionStorage.setItem("prizecheck:riftbound:add-queue:a:page", "{not json");
  sessionStorage.setItem("prizecheck:add-queue:a:page", "{not json");
  expect(hasStoredAddQueue("a", "page", "riftbound")).toBe(false);
  expect(
    sessionStorage.getItem("prizecheck:riftbound:add-queue:a:page")
  ).toBeNull();
  expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).toBe(
    "{not json"
  );
  expect(hasStoredAddQueue("a", "page")).toBe(false);
  expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).toBeNull();
});

test.each(["pokemon", "riftbound"] as const)(
  "mounting the %s queue never deletes the other game's draft for another account",
  async (game) => {
    caught = null;
    vi.mocked(browseEditions).mockClear();
    sessionStorage.setItem("prizecheck:add-queue:a:page", pokemonDraft);
    sessionStorage.setItem(
      "prizecheck:riftbound:add-queue:b:page",
      riftboundDraft
    );
    const root = createRoot(document.createElement("div"));
    function Owner() {
      useStoredAddQueue<unknown>("page", sourceFor(game));
      return null;
    }
    // Pokémon mounts as account "a" and Riftbound as account "b", each beside the other game's draft.
    const account = game === "pokemon" ? "a" : "b";
    await act(async () =>
      root.render(h(AddQueueAccount.Provider, { value: account }, h(Owner)))
    );
    await pause();
    // Each mounted queue may store its own restored draft again; the other game's is left exactly as it was.
    if (game === "pokemon")
      expect(
        sessionStorage.getItem("prizecheck:riftbound:add-queue:b:page")
      ).toBe(riftboundDraft);
    else
      expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).toBe(
        pokemonDraft
      );
    expect(
      sessionStorage.getItem("prizecheck:add-queue:a:page")
    ).not.toBeNull();
    expect(
      sessionStorage.getItem("prizecheck:riftbound:add-queue:b:page")
    ).not.toBeNull();
    await act(async () => root.unmount());
  }
);

test("a Pokémon mount still clears Pokémon queues that belong to another account", async () => {
  sessionStorage.setItem("prizecheck:add-queue:old:page", pokemonDraft);
  sessionStorage.setItem("prizecheck:add-queue:a:page", pokemonDraft);
  const root = createRoot(document.createElement("div"));
  function Owner() {
    useStoredAddQueue("page", pokemonAddQueue);
    return null;
  }
  await act(async () =>
    root.render(h(AddQueueAccount.Provider, { value: "a" }, h(Owner)))
  );
  await pause();
  expect(sessionStorage.getItem("prizecheck:add-queue:old:page")).toBeNull();
  expect(sessionStorage.getItem("prizecheck:add-queue:a:page")).not.toBeNull();
  await act(async () => root.unmount());
});
