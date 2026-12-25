// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollectionError, type LocationNode } from "./collection";
import { quantity, ZERO } from "./quantity";
import { editions } from "./local/fixtures";
import {
  LOCATION_REFRESHING_MESSAGE,
  LOCATION_RELOAD_FAILED_MESSAGE,
  LOCATION_REVIEW_MESSAGE,
  locationFacts,
  type LocationFact,
  type LocationStep,
} from "./locationDestinations";
import {
  LocationWriteDialog,
  locationError,
  staleLocationCodes,
} from "./LocationWrites";
import {
  queueLocationFixtureChange,
  collectionFixtureReader,
  collectionFixtureStore,
  collectionFixtureWriter,
  resetCollectionFixtures,
  type CollectionScenario,
} from "./local/collectionFixtures";
vi.mock("../../ui/Dialog", () => ({
  Dialog: ({ children }: { children: React.ReactNode }) =>
    createElement("div", { role: "dialog" }, children),
}));
beforeEach(() => {
  vi.useFakeTimers();
  resetCollectionFixtures();
});
afterEach(() => vi.useRealTimers());
/** Chooses one of the Location's actions from its ⋯ menu. */
async function chooseAction(name: "Rename" | "Move" | "Delete") {
  await act(async () => {
    document
      .querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
      .click();
  });
  await act(async () => {
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent === name)!
      .click();
  });
}
async function mount(
  scenario: CollectionScenario = "normal",
  id?: string,
  prepare?: (store: ReturnType<typeof collectionFixtureStore>) => void,
  counted = false
) {
  const dom = new JSDOM('<div id="root"></div>');
  vi.stubGlobal("window", dom.window);
  vi.stubGlobal("document", dom.window.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom lays nothing out, and Menu closes when its trigger is out of view.
  for (const side of ["clientWidth", "clientHeight"] as const)
    vi.spyOn(dom.window.document.documentElement, side, "get").mockReturnValue(
      1000
    );
  vi.spyOn(
    dom.window.HTMLElement.prototype,
    "getBoundingClientRect"
  ).mockReturnValue({
    x: 10,
    y: 10,
    top: 10,
    left: 10,
    right: 40,
    bottom: 40,
    width: 30,
    height: 30,
  } as DOMRect);
  const root = createRoot(document.getElementById("root")!);
  const writer = collectionFixtureWriter("a", scenario);
  const reader = collectionFixtureReader("a", scenario);
  const store = collectionFixtureStore("a", scenario);
  prepare?.(store);
  const confirmed = vi.fn();
  const originalCreate = writer.createLocation;
  const create = vi.spyOn(writer, "createLocation");
  const render = () =>
    createElement(LocationWriteDialog, {
      action: { mode: id ? "settings" : "create", id, viewKey: "all" },
      nodes: structuredClone(store.locations).map((n) => ({
        ...n,
        copyCount: counted
          ? quantity(store.rows.filter((r) => r.locationId === n.id).length)
          : ZERO,
      })),
      reader,
      writer,
      returnFocus: { current: null },
      onClose: vi.fn(),
      onConfirmed: confirmed,
    });
  await act(async () => root.render(render()));
  const submit = () =>
    document
      .querySelector("form")!
      .dispatchEvent(
        new dom.window.Event("submit", { bubbles: true, cancelable: true })
      );
  const cleanup = async () => {
    await act(async () => root.unmount());
    dom.window.close();
    vi.unstubAllGlobals();
  };
  // Submit directly: lifecycle guards also apply to invalid requests.
  return {
    root,
    reader,
    writer,
    originalCreate,
    create,
    store,
    confirmed,
    submit,
    cleanup,
  };
}
it("guards double submit before React disables the button", async () => {
  const f = await mount();
  try {
    f.create.mockResolvedValue({
      ownerRevision: 2,
      location: {
        id: "new",
        name: "New",
        parent_id: null,
        kind: "storage_leaf",
        depth: 1,
        version: 1,
      },
    });
    await act(async () => {
      f.submit();
      f.submit();
    });
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.confirmed).toHaveBeenCalledTimes(1);
  } finally {
    await f.cleanup();
  }
});
it("retains exactly the same key and payload on a transient retry", async () => {
  const f = await mount();
  try {
    f.create
      .mockRejectedValueOnce(new Error("Transient"))
      .mockResolvedValueOnce({
        ownerRevision: 2,
        location: {
          id: "new",
          name: "New",
          parent_id: null,
          kind: "storage_leaf",
          depth: 1,
          version: 1,
        },
      });
    await act(async () => f.submit());
    await act(async () => f.submit());
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(f.create.mock.calls[0][0]).toEqual(f.create.mock.calls[1][0]);
    expect(f.create.mock.calls[0][1].idempotencyKey).toBe(
      f.create.mock.calls[1][1].idempotencyKey
    );
    expect(f.confirmed).toHaveBeenCalledTimes(1);
  } finally {
    await f.cleanup();
  }
});
it("ignores a confirmed result arriving after unmount even when abort is ignored", async () => {
  const f = await mount();
  try {
    let resolve!: (
      r: Awaited<ReturnType<typeof f.writer.createLocation>>
    ) => void;
    f.create.mockImplementation(
      () =>
        new Promise((yes) => {
          resolve = yes;
        })
    );
    await act(async () => f.submit());
    await act(async () => f.root.render(null));
    await act(async () =>
      resolve({
        ownerRevision: 2,
        location: {
          id: "new",
          name: "New",
          parent_id: null,
          kind: "storage_leaf",
          depth: 1,
          version: 1,
        },
      })
    );
    expect(f.confirmed).not.toHaveBeenCalled();
    expect(f.create.mock.calls[0][1].signal.aborted).toBe(true);
  } finally {
    await f.cleanup();
  }
});
it("never submits an unchanged rename, or offers the current parent for Move", async () => {
  const f = await mount("normal", "3");
  const edit = vi.spyOn(f.writer, "editLocation");
  try {
    await chooseAction("Rename");
    expect(
      document.querySelector<HTMLButtonElement>('button[type="submit"]')!
        .disabled
    ).toBe(true);
    await act(async () => f.submit());
    expect(edit).not.toHaveBeenCalled();
    expect(f.store.revision).toBe(1);
  } finally {
    await f.cleanup();
  }
  const moved = await mount("normal", "3");
  try {
    await chooseAction("Move");
    expect(document.querySelector('option[value="2"]')).toBe(null);
    expect(
      document.querySelector<HTMLButtonElement>('button[type="submit"]')!
        .disabled
    ).toBe(true);
  } finally {
    await moved.cleanup();
  }
});
it("reloads a genuinely stale destination and retries its new parentVersion with a fresh key exactly once", async () => {
  const f = await mount("location-stale", "5");
  const edit = vi.spyOn(f.writer, "editLocation");
  try {
    await chooseAction("Move");
    await act(async () => {
      const select = document.querySelector("select")!;
      select.value = "2";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(edit.mock.calls[0][0]).toMatchObject({
      version: 1,
      parentVersion: 1,
    });
    expect(f.store.locations.find((n) => n.id === "2")!.version).toBe(2);
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((b) => b.textContent === "Reload and Retry")!
        .click();
      await vi.runAllTimersAsync();
    });
    expect(edit.mock.calls[1][0]).toMatchObject({
      version: 1,
      parentVersion: 2,
    });
    expect(edit.mock.calls[0][1].idempotencyKey).not.toBe(
      edit.mock.calls[1][1].idempotencyKey
    );
    expect(f.confirmed).toHaveBeenCalledTimes(1);
    expect(f.store.revision).toBe(2);
  } finally {
    await f.cleanup();
  }
});
it.each([
  ["INVALID_LOCATION_NAME", "create", "Enter a name of 1 to 120 characters."],
  [
    "LOCATION_NAME_CONFLICT",
    "move",
    "Binders already has a Location named Box.",
  ],
  [
    "LOCATION_NOT_FOUND",
    "create",
    "That parent Location no longer exists. Choose another parent.",
  ],
  ["DECK_CANNOT_HAVE_CHILDREN", "move", "A Deck cannot contain Locations."],
  [
    "LOCATION_NOT_EMPTY",
    "rename",
    "The top-level Unsorted Location can only be renamed or moved once it is empty.",
  ],
  [
    "LOCATION_NOT_EMPTY",
    "move",
    "The top-level Unsorted Location can only be renamed or moved once it is empty.",
  ],
  [
    "LOCATION_NOT_EMPTY",
    "delete",
    "Only an empty Location with no children can be deleted.",
  ],
] as const)("maps %s in the %s step", (code, step, message) => {
  expect(locationError(new CollectionError(code), "Box", step, "Binders")).toBe(
    message
  );
});
it("classifies all tree-change refusals for reload and retry", () => {
  for (const code of [
    "STALE_LOCATION",
    "STOCKED_LOCATION_REQUIRES_CONVERSION",
    "INVALID_LOCATION_CONVERSION",
    "LOCATION_CYCLE",
    "LOCATION_NOT_FOUND",
  ])
    expect(staleLocationCodes.has(code)).toBe(true);
});
it.each([
  [
    "cycle",
    "5",
    "2",
    { kind: "cycle", id: "2", parentId: "5" },
    "LOCATION_CYCLE",
  ],
  [
    "missing destination",
    "5",
    "2",
    { kind: "delete", id: "2" },
    "LOCATION_NOT_FOUND",
  ],
] as const)(
  "resets a %s destination after refusal and never repeats the refused write",
  async (_reason, id, destination, change, code) => {
    const f = await mount("normal", id);
    const edit = vi.spyOn(f.writer, "editLocation");
    try {
      await chooseAction("Move");
      await act(async () => {
        const select = document.querySelector("select")!;
        select.value = destination;
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      queueLocationFixtureChange("a", change);
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      expect(edit).toHaveBeenCalledTimes(1);
      await expect(edit.mock.results[0].value).rejects.toMatchObject({ code });
      expect(document.querySelector("select")!.value).toBe("__choose__");
      expect(document.querySelector('[role="alert"]')!.textContent).toContain(
        LOCATION_REVIEW_MESSAGE
      );
      const retry = [...document.querySelectorAll("button")].find(
        (b) => b.textContent === "Reload and Retry"
      )!;
      expect(retry.disabled).toBe(true);
      await act(async () => {
        retry.click();
        f.submit();
        await vi.runAllTimersAsync();
      });
      expect(edit).toHaveBeenCalledTimes(1);
      expect(f.confirmed).not.toHaveBeenCalled();
    } finally {
      await f.cleanup();
    }
  }
);
it("offers only the gone alert and picker when the edited Location disappears", async () => {
  const f = await mount("normal", "5");
  const edit = vi.spyOn(f.writer, "editLocation");
  try {
    await chooseAction("Move");
    await act(async () => {
      const select = document.querySelector("select")!;
      select.value = "2";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    queueLocationFixtureChange("a", { kind: "delete", id: "5" });
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(edit).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(
      "That Location no longer exists."
    );
    expect(document.querySelector("form")).toBe(null);
    expect(
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent === "Reload and Retry"
      )
    ).toBe(false);
    expect(
      [...document.querySelectorAll("button")].some(
        (b) => b.textContent === "Binders"
      )
    ).toBe(true);
  } finally {
    await f.cleanup();
  }
});
it("a create parent that gains cards offers conversion without resending the refused request", async () => {
  const f = await mount();
  const create = f.originalCreate;
  f.create.mockImplementation((input, options) =>
    create({ ...input, name: "New child" }, options)
  );
  try {
    await act(async () => {
      const select = document.querySelector("select")!;
      select.value = "5";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    queueLocationFixtureChange("a", { kind: "stock", id: "5" });
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(document.querySelector("select")!.value).toBe("5");
    const radio = document.querySelector<HTMLInputElement>(
      'input[type="radio"]'
    )!;
    expect(radio).not.toBe(null);
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(f.create).toHaveBeenCalledTimes(1);
    await act(async () => radio.click());
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(f.create).toHaveBeenCalledTimes(2);
    expect(f.create.mock.calls[1][0].conversion).toBe("move_holdings_to_child");
    expect(f.confirmed).toHaveBeenCalledTimes(1);
  } finally {
    await f.cleanup();
  }
});

it("never claims a refresh that did not happen, and Retry reads the tree before any command is resent", async () => {
  const f = await mount("location-stale", "5");
  const edit = vi.spyOn(f.writer, "editLocation");
  const read = vi.spyOn(f.reader, "locations");
  const alert = () => document.querySelector('[role="alert"]')!.textContent;
  const retry = () =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === "Reload and Retry"
    )!;
  try {
    await chooseAction("Move");
    await act(async () => {
      const select = document.querySelector("select")!;
      select.value = "2";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    const down = read.mockRejectedValue(new Error("Network down"));
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    // The refusal went out once; its automatic read failed, so nothing was refreshed.
    expect(edit).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(alert()).toBe(LOCATION_RELOAD_FAILED_MESSAGE);
    expect(alert()).not.toContain("has been refreshed");
    expect(retry().disabled).toBe(false);
    // Retry, and Enter in the form, read first; a second read failure sends nothing and stays truthful.
    await act(async () => {
      retry().click();
      await vi.runAllTimersAsync();
    });
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(edit).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(3);
    expect(alert()).toBe(LOCATION_RELOAD_FAILED_MESSAGE);
    expect(retry()).toBeDefined();
    // Once the read works, the tree is re-reviewed and only then is the command sent with a fresh key.
    down.mockRestore();
    await act(async () => {
      retry().click();
      await vi.runAllTimersAsync();
    });
    expect(edit).toHaveBeenCalledTimes(2);
    expect(edit.mock.calls[1][0]).toMatchObject({
      version: 1,
      parentVersion: 2,
    });
    expect(edit.mock.calls[0][1].idempotencyKey).not.toBe(
      edit.mock.calls[1][1].idempotencyKey
    );
    expect(f.confirmed).toHaveBeenCalledTimes(1);
  } finally {
    await f.cleanup();
  }
});
it("says the list was refreshed only when the refresh worked", async () => {
  const f = await mount("location-stale", "5");
  try {
    await chooseAction("Move");
    await act(async () => {
      const select = document.querySelector("select")!;
      select.value = "2";
      select.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(
      LOCATION_REVIEW_MESSAGE
    );
  } finally {
    await f.cleanup();
  }
});

type Store = ReturnType<typeof collectionFixtureStore>;
const shownChanges: [string, (store: Store, round?: number) => void, string][] =
  [
    [
      "the destination's parent is renamed",
      (store, round = 1) => {
        store.locations.find((n) => n.id === "6")!.name = `Archive ${round}`;
      },
      "Moving To: Archive 1 / Shelf (was Archive / Shelf)",
    ],
    [
      "the destination's parent is moved",
      (store) => {
        store.locations.find((n) => n.id === "6")!.parent_id = "2";
      },
      "Moving To: Binders / Archive / Shelf (was Archive / Shelf)",
    ],
    [
      "the Location itself is renamed",
      (store) => {
        store.locations.find((n) => n.id === "5")!.name = "Spare binder";
      },
      "Location: Spare binder (was Empty binder)",
    ],
    [
      "the Location's contents change",
      (store) => {
        store.rows.push({
          edition: editions[0],
          locationId: "5",
          quantity: 1,
          version: store.revision,
        });
      },
      "Copies: 1 copy (was 0 copies)",
    ],
  ];
/** An Archive folder holding an empty Shelf, so a destination has an ancestor that can change. */
const withArchive = (store: Store) => {
  const base = store.locations.find((n) => n.id === "3")!;
  store.locations.push(
    {
      ...base,
      id: "6",
      name: "Archive",
      parent_id: null,
      kind: "organization",
      depth: 1,
    },
    {
      ...base,
      id: "7",
      name: "Shelf",
      parent_id: "6",
      kind: "storage_leaf",
      depth: 2,
    }
  );
};
async function openMove(destination: string) {
  const f = await mount("location-stale", "5", withArchive);
  await chooseAction("Move");
  await act(async () => {
    const select = document.querySelector("select")!;
    select.value = destination;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  return f;
}
const retryButton = () =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent === "Reload and Retry"
  )!;
const press = (how: "retry" | "enter", f: { submit: () => void }) =>
  act(async () => {
    if (how === "retry") retryButton().click();
    else f.submit();
    await vi.runAllTimersAsync();
  });
describe.each([
  ["the first reload succeeded", false],
  ["the first reload failed", true],
] as const)("when %s", (_label, firstReadFails) => {
  it.each(
    shownChanges.flatMap(([change, apply, text]) =>
      (["retry", "enter"] as const).map(
        (how) => [change, apply, text, how] as const
      )
    )
  )(
    "sends nothing when %s until the collector confirms again (%s)",
    async (_change, apply, text, how) => {
      const f = await openMove("7");
      const edit = vi.spyOn(f.writer, "editLocation");
      const read = vi.spyOn(f.reader, "locations");
      if (firstReadFails) read.mockRejectedValueOnce(new Error("down"));
      try {
        await act(async () => {
          f.submit();
          await vi.runAllTimersAsync();
        });
        expect(edit).toHaveBeenCalledTimes(1);
        apply(f.store);
        await press(how, f);
        // The refreshed Locations are shown, and nothing was sent.
        expect(edit).toHaveBeenCalledTimes(1);
        expect(f.confirmed).not.toHaveBeenCalled();
        const alert = document.querySelector<HTMLElement>('[role="alert"]')!;
        expect(alert.textContent).toContain(LOCATION_REVIEW_MESSAGE);
        expect(alert.textContent).toContain(text);
        expect(document.activeElement).toBe(alert);
        // Confirming what is now on screen sends once, with a fresh key and the current versions.
        await press(how, f);
        expect(edit).toHaveBeenCalledTimes(2);
        expect(edit.mock.calls[0][1].idempotencyKey).not.toBe(
          edit.mock.calls[1][1].idempotencyKey
        );
        expect(f.confirmed).toHaveBeenCalledTimes(1);
      } finally {
        await f.cleanup();
      }
    }
  );
  it("catches a second change between the display and the confirmation", async () => {
    const f = await openMove("7");
    const edit = vi.spyOn(f.writer, "editLocation");
    const read = vi.spyOn(f.reader, "locations");
    if (firstReadFails) read.mockRejectedValueOnce(new Error("down"));
    try {
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      shownChanges[0][1](f.store, 1);
      await press("retry", f);
      shownChanges[0][1](f.store, 2);
      await press("retry", f);
      expect(edit).toHaveBeenCalledTimes(1);
      expect(f.confirmed).not.toHaveBeenCalled();
      await press("retry", f);
      expect(edit).toHaveBeenCalledTimes(2);
      expect(f.confirmed).toHaveBeenCalledTimes(1);
    } finally {
      await f.cleanup();
    }
  });
  it("still sends once with a fresh key when nothing shown changed", async () => {
    const f = await openMove("2");
    const edit = vi.spyOn(f.writer, "editLocation");
    const read = vi.spyOn(f.reader, "locations");
    if (firstReadFails) read.mockRejectedValueOnce(new Error("down"));
    try {
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      await press("retry", f);
      expect(edit).toHaveBeenCalledTimes(2);
      expect(edit.mock.calls[1][0]).toMatchObject({ parentVersion: 2 });
      expect(edit.mock.calls[0][1].idempotencyKey).not.toBe(
        edit.mock.calls[1][1].idempotencyKey
      );
      expect(f.confirmed).toHaveBeenCalledTimes(1);
    } finally {
      await f.cleanup();
    }
  });
});

// ---- Every fact the form states can pause a reloaded retry, and is on screen to be seen first.
const setInput = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value"
  )!.set!;
  setter.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
};
const typeInto = (label: string, value: string) =>
  act(async () => {
    const input = [...document.querySelectorAll("label")]
      .find((l) => l.textContent?.startsWith(label))!
      .querySelector("input")!;
    setInput(input, value);
  });
const choose = (value: string) =>
  act(async () => {
    const select = document.querySelector("select")!;
    select.value = value;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
const clickButton = (text: string) =>
  act(async () => {
    [...document.querySelectorAll("button")]
      .find((b) => b.textContent === text)!
      .click();
  });
const addCopy = (store: Store, locationId = "5") =>
  store.rows.push({
    edition: editions[0],
    locationId,
    quantity: 1,
    version: store.revision,
  });
const dropCopy = (store: Store, locationId = "5") => {
  const at = store.rows.findIndex((r) => r.locationId === locationId);
  store.rows.splice(at, 1);
};
const addChild = (store: Store) => {
  const base = store.locations.find((n) => n.id === "3")!;
  store.locations.push({
    ...base,
    id: "8",
    name: "Pocket",
    parent_id: "5",
    kind: "storage_leaf",
    depth: 2,
  });
};
const renameSource = (store: Store) => {
  store.locations.find((n) => n.id === "5")!.name = "Spare binder";
};
const renameArchive = (store: Store) => {
  store.locations.find((n) => n.id === "6")!.name = "Archive 1";
};
async function open(step: LocationStep) {
  if (step === "create") {
    const f = await mount("normal", undefined, withArchive);
    await choose("6");
    await typeInto("Name", "New shelf");
    return f;
  }
  const f = await mount("normal", "5", withArchive);
  await chooseAction(
    step === "rename" ? "Rename" : step === "move" ? "Move" : "Delete"
  );
  if (step === "rename") await typeInto("New Name", "Renamed binder");
  if (step === "move") await choose("7");
  if (step === "delete") await typeInto("Location Name", "Empty binder");
  return f;
}
const methodOf = {
  create: "createLocation",
  rename: "editLocation",
  move: "editLocation",
  delete: "deleteLocation",
} as const;
const alertEl = () => document.querySelector<HTMLElement>('[role="alert"]')!;
const factsText = () => document.querySelector("dl")?.textContent ?? "";
type Cell = [
  LocationStep,
  LocationFact["key"],
  (store: Store) => void,
  string,
  boolean,
];
const cells: Cell[] = [
  [
    "rename",
    "path",
    renameSource,
    "Location: Spare binder (was Empty binder)",
    true,
  ],
  [
    "move",
    "path",
    renameSource,
    "Location: Spare binder (was Empty binder)",
    true,
  ],
  ["move", "copies", (s) => addCopy(s), "Copies: 1 copy (was 0 copies)", true],
  ["move", "inside", addChild, "Locations Inside: 1 (was 0)", true],
  [
    "move",
    "parent",
    renameArchive,
    "Moving To: Archive 1 / Shelf (was Archive / Shelf)",
    true,
  ],
  [
    "delete",
    "path",
    renameSource,
    "Location: Spare binder (was Empty binder)",
    false,
  ],
  [
    "delete",
    "copies",
    (s) => addCopy(s),
    "Copies: 1 copy (was 0 copies)",
    false,
  ],
  ["delete", "inside", addChild, "Locations Inside: 1 (was 0)", false],
  [
    "create",
    "parent",
    renameArchive,
    "Adding To: Archive 1 (was Archive)",
    true,
  ],
];
describe.each(cells)(
  "a changed %s fact: %s",
  (step, _key, mutate, text, sendsAfter) => {
    it.each(["retry", "enter"] as const)(
      "pauses the reloaded retry (%s) and lists the change",
      async (how) => {
        const f = await open(step);
        const send = vi.spyOn(f.writer, methodOf[step]);
        send.mockRejectedValueOnce(new CollectionError("STALE_LOCATION"));
        try {
          await act(async () => {
            f.submit();
            await vi.runAllTimersAsync();
          });
          expect(send).toHaveBeenCalledTimes(1);
          const before = factsText();
          mutate(f.store);
          await press(how, f);
          expect(send).toHaveBeenCalledTimes(1);
          expect(f.confirmed).not.toHaveBeenCalled();
          expect(factsText()).not.toBe(before);
          expect(alertEl().textContent).toContain(LOCATION_REVIEW_MESSAGE);
          expect(alertEl().textContent).toContain(text);
          expect(document.activeElement).toBe(alertEl());
          await press(how, f);
          if (sendsAfter) {
            expect(send).toHaveBeenCalledTimes(2);
            expect(f.confirmed).toHaveBeenCalledTimes(1);
          } else {
            expect(send).toHaveBeenCalledTimes(1);
            expect(retryButton().disabled).toBe(true);
          }
        } finally {
          await f.cleanup();
        }
      }
    );
  }
);
it("pauses a create whose parent gains cards to move, and a conversion must then be chosen", async () => {
  const f = await mount("normal", undefined, withArchive);
  await choose("5");
  await typeInto("Name", "New shelf");
  const create = vi.spyOn(f.writer, "createLocation");
  create.mockRejectedValueOnce(new CollectionError("STALE_LOCATION"));
  try {
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    addCopy(f.store);
    await press("retry", f);
    expect(create).toHaveBeenCalledTimes(1);
    expect(alertEl().textContent).toContain(
      "Copies to Move: 1 copy (was none)"
    );
    expect(retryButton().disabled).toBe(true);
    expect(factsText()).toContain("Copies to Move");
  } finally {
    await f.cleanup();
  }
});
it("moves into a parent that gains or loses cards only after the change is shown", async () => {
  const f = await open("move");
  const send = vi.spyOn(f.writer, "editLocation");
  try {
    addCopy(f.store, "7");
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    await expect(send.mock.results[0].value).rejects.toMatchObject({
      code: "STOCKED_LOCATION_REQUIRES_CONVERSION",
    });
    expect(send.mock.calls[0][0].conversion).toBeUndefined();
    expect(document.querySelector("select")!.value).toBe("7");
    expect(alertEl().textContent).toContain(
      "Copies Already There: 1 copy (was none)"
    );
    expect(document.body.textContent).toContain(
      "Shelf holds 1 copy. They move into a new Unsorted child inside it, so every card stays in a storage location."
    );
    addCopy(f.store, "7");
    await press("retry", f);
    expect(send).toHaveBeenCalledTimes(1);
    expect(alertEl().textContent).toContain(
      "Copies Already There: 2 copies (was 1 copy)"
    );
    await press("retry", f);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject({
      parentId: "7",
      conversion: "create_unsorted_child",
    });
    expect(f.confirmed).toHaveBeenCalledTimes(1);
    const nested = f.store.locations.find(
      (n) => n.parent_id === "7" && n.name === "Unsorted"
    )!;
    expect(f.store.rows.filter((r) => r.locationId === nested.id)).toHaveLength(
      2
    );
  } finally {
    await f.cleanup();
  }
});
const pick = (conversion: string) =>
  act(async () =>
    document
      .querySelector<HTMLInputElement>(`input[value="${conversion}"]`)!
      .click()
  );
/** The create form with a stocked Empty binder as the parent. */
async function openStockedCreate(name: string) {
  const f = await mount("normal", undefined, (store) => addCopy(store), true);
  await choose("5");
  await typeInto("Name", name);
  return f;
}
it("asks where a stocked parent's cards go, choosing neither place, and sends the choice", async () => {
  const f = await openStockedCreate("Pages");
  try {
    expect(document.querySelector("legend")!.textContent).toBe(
      "Empty binder contains cards. Where should they go?"
    );
    expect(
      [...document.querySelectorAll("fieldset label")].map((l) => l.textContent)
    ).toEqual([
      "Move Existing Cards into Pages",
      "Create a Separate Unsorted Child for Existing Cards",
    ]);
    expect(document.querySelectorAll("input:checked")).toHaveLength(0);
    await act(async () => f.submit());
    expect(f.create).not.toHaveBeenCalled();
    await pick("create_unsorted_child");
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(f.create.mock.calls[0][0]).toMatchObject({
      parentId: "5",
      conversion: "create_unsorted_child",
    });
    expect(f.confirmed).toHaveBeenCalledTimes(1);
  } finally {
    await f.cleanup();
  }
});
it("refuses a new Location named Unsorted beside a separate Unsorted, before or after sending", async () => {
  const collision =
    "The separate Unsorted child needs a unique name. Use another name for the new Location, or move the cards into it.";
  const f = await openStockedCreate(" unsorted ");
  try {
    await pick("create_unsorted_child");
    await act(async () => f.submit());
    expect(f.create).not.toHaveBeenCalled();
    expect(alertEl().textContent).toBe(collision);
    expect(document.activeElement).toBe(
      document.querySelector("[data-autofocus]")
    );
    await typeInto("Name", "Pages");
    expect(alertEl()).toBe(null);
    f.create.mockRejectedValueOnce(
      new CollectionError("LOCATION_NAME_CONFLICT")
    );
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(alertEl().textContent).toBe(collision);
    // The cards going into the new Location need no Unsorted, so the name is free.
    await typeInto("Name", "Unsorted");
    await pick("move_holdings_to_child");
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(f.confirmed).toHaveBeenCalledTimes(1);
  } finally {
    await f.cleanup();
  }
});
it("offers the top-level Unsorted's own actions, and explains a refusal while it holds cards", async () => {
  const f = await mount("normal", "1", undefined, true);
  try {
    await chooseAction("Rename");
    await typeInto("New Name", "Loose cards");
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(alertEl().textContent).toBe(
      "The top-level Unsorted Location can only be renamed or moved once it is empty."
    );
    f.store.rows = f.store.rows.filter((r) => r.locationId !== "1");
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(f.confirmed).toHaveBeenCalledTimes(1);
    expect(f.store.locations.find((n) => n.id === "1")!.name).toBe(
      "Loose cards"
    );
  } finally {
    await f.cleanup();
  }
});
it("shows every fact in the form, and the table covers every key locationFacts returns", async () => {
  const tree = (copies: number): LocationNode[] => {
    const node = (
      id: string,
      parent_id: string | null,
      kind: string,
      copyCount = 0
    ): LocationNode => ({
      id,
      name: `N${id}`,
      parent_id,
      kind,
      version: 1,
      depth: parent_id ? 2 : 1,
      copyCount: quantity(copyCount),
    });
    return [
      node("a", null, "organization"),
      node("b", "a", "storage_leaf", copies),
      node("c", null, "storage_leaf"),
    ];
  };
  const keysOf = (step: LocationStep) =>
    new Set(
      [tree(0), tree(2)].flatMap((t) =>
        ["", "a", "b", "__choose__"].flatMap((parent) =>
          ["a", "b", "c", undefined].flatMap((id) =>
            locationFacts(step, t, id, parent).map((fact) => fact.key)
          )
        )
      )
    );
  for (const step of ["create", "rename", "move", "delete"] as const) {
    const tested = new Set(cells.filter((c) => c[0] === step).map((c) => c[1]));
    // The copies in a stocked parent have their own tests: above for a create, below for a move.
    if (step === "create" || step === "move") tested.add("stock");
    expect(tested).toEqual(keysOf(step));
    const f = await open(step);
    try {
      const expected = locationFacts(
        step,
        structuredClone(f.store.locations).map((n) => ({
          ...n,
          copyCount: ZERO,
        })),
        step === "create" ? undefined : "5",
        step === "move" ? "7" : step === "create" ? "6" : ""
      );
      const dl = document.querySelector("dl")!;
      expect([...dl.querySelectorAll("dt")].map((t) => t.textContent)).toEqual(
        expected.map((fact) => fact.label)
      );
      expect([...dl.querySelectorAll("dd")].map((d) => d.textContent)).toEqual(
        expected.map((fact) => fact.value)
      );
    } finally {
      await f.cleanup();
    }
  }
});
describe("moving a Location", () => {
  async function moveWithRefusal(options?: { failFirstRead?: boolean }) {
    const f = await open("move");
    const send = vi.spyOn(f.writer, "editLocation");
    send.mockRejectedValueOnce(new CollectionError("STALE_LOCATION"));
    if (options?.failFirstRead)
      vi.spyOn(f.reader, "locations").mockRejectedValueOnce(new Error("down"));
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    return { f, send };
  }
  it("lists a change to the source and the destination together", async () => {
    const { f, send } = await moveWithRefusal();
    try {
      addCopy(f.store);
      renameArchive(f.store);
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toContain("Copies: 1 copy (was 0 copies)");
      expect(alertEl().textContent).toContain("Moving To: Archive 1 / Shelf");
    } finally {
      await f.cleanup();
    }
  });
  it("pauses again for a second change and for a revert of a change that was shown, then sends once", async () => {
    const { f, send } = await moveWithRefusal();
    try {
      addCopy(f.store);
      await press("retry", f);
      expect(alertEl().textContent).toContain("Copies: 1 copy (was 0 copies)");
      addCopy(f.store);
      await press("retry", f);
      expect(alertEl().textContent).toContain("Copies: 2 copies (was 1 copy)");
      dropCopy(f.store);
      dropCopy(f.store);
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toContain(
        "Copies: 0 copies (was 2 copies)"
      );
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(2);
      expect(f.confirmed).toHaveBeenCalledTimes(1);
    } finally {
      await f.cleanup();
    }
  });
  it("sends when a change was made and undone before it was ever shown", async () => {
    const { f, send } = await moveWithRefusal();
    try {
      addCopy(f.store);
      dropCopy(f.store);
      renameArchive(f.store);
      f.store.locations.find((n) => n.id === "6")!.name = "Archive";
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(2);
      expect(f.confirmed).toHaveBeenCalledTimes(1);
    } finally {
      await f.cleanup();
    }
  });
  it("diffs against the last facts shown after a failed reload", async () => {
    const { f, send } = await moveWithRefusal({ failFirstRead: true });
    try {
      expect(alertEl().textContent).toContain(LOCATION_RELOAD_FAILED_MESSAGE);
      addCopy(f.store);
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toContain("Copies: 1 copy (was 0 copies)");
    } finally {
      await f.cleanup();
    }
  });
  it("still alerts after a failed reload when the collector edits a field and then something changes", async () => {
    const { f, send } = await moveWithRefusal({ failFirstRead: true });
    try {
      await choose("2");
      await choose("7");
      addCopy(f.store);
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toContain("Copies: 1 copy (was 0 copies)");
      expect(document.activeElement).toBe(alertEl());
    } finally {
      await f.cleanup();
    }
  });
  it("lists a change that arrives in the refusal's own refresh", async () => {
    const f = await open("move");
    const send = vi.spyOn(f.writer, "editLocation");
    send.mockImplementationOnce(async () => {
      addCopy(f.store);
      throw new CollectionError("STALE_LOCATION");
    });
    try {
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toContain("Copies: 1 copy (was 0 copies)");
      expect(document.activeElement).toBe(alertEl());
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      await f.cleanup();
    }
  });
  describe.each([
    [
      "a definitive refusal",
      () => new CollectionError("LOCATION_NAME_CONFLICT"),
    ],
    ["an uncertain failure", () => new Error("network down")],
  ] as const)("after a reviewed change and then %s", (_label, failure) => {
    it("keeps focus off the old alert as the read starts and inside the dialog once the write fails", async () => {
      const { f, send } = await moveWithRefusal();
      const dialog = () => document.querySelector("[role='dialog']")!;
      const inside = () => {
        const active = document.activeElement;
        expect(active).not.toBe(document.body);
        expect(dialog().contains(active)).toBe(true);
      };
      try {
        addCopy(f.store);
        await press("retry", f);
        expect(document.activeElement).toBe(alertEl());
        // The collector tabs to Reload and retry and presses it with nothing changed since.
        const button = retryButton();
        button.focus();
        let release!: () => void;
        const read = vi.spyOn(f.reader, "locations");
        const real =
          read.getMockImplementation() ?? f.reader.locations.bind(f.reader);
        read.mockImplementationOnce(
          (signal) =>
            new Promise((resolve) => {
              release = () => resolve(real(signal));
            })
        );
        send.mockRejectedValueOnce(failure());
        await act(async () => {
          button.click();
        });
        expect(alertEl().textContent).toContain(LOCATION_REFRESHING_MESSAGE);
        // The read starting does not pull focus back to the old alert.
        expect(document.activeElement).not.toBe(alertEl());
        inside();
        await act(async () => {
          release();
          await vi.runAllTimersAsync();
        });
        expect(send).toHaveBeenCalledTimes(2);
        expect(f.confirmed).not.toHaveBeenCalled();
        expect(alertEl()).not.toBe(null);
        inside();
      } finally {
        await f.cleanup();
      }
    });
  });
  it("offers the picker and focuses the notice when the source is deleted", async () => {
    const { f, send } = await moveWithRefusal();
    try {
      f.store.locations.splice(
        f.store.locations.findIndex((n) => n.id === "5"),
        1
      );
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toBe("That Location no longer exists.");
      expect(document.activeElement).toBe(alertEl());
      expect(document.querySelector("form")).toBe(null);
    } finally {
      await f.cleanup();
    }
  });
  it("says the destination is no longer chosen when it is deleted, and disables Retry until one is picked", async () => {
    const { f, send } = await moveWithRefusal();
    try {
      f.store.locations.splice(
        f.store.locations.findIndex((n) => n.id === "7"),
        1
      );
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toContain(
        "Moving To: Not chosen (was Archive / Shelf)"
      );
      expect(retryButton().disabled).toBe(true);
      await choose("2");
      // The read is still owed: the button stays Reload and retry, now enabled.
      expect(retryButton().disabled).toBe(false);
      expect(
        [...document.querySelectorAll("button")].some(
          (b) => b.textContent === "Move Location"
        )
      ).toBe(false);
    } finally {
      await f.cleanup();
    }
  });
  it("sends on the first Retry when only a version changed", async () => {
    const { f, send } = await moveWithRefusal();
    try {
      f.store.locations.find((n) => n.id === "7")!.version++;
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(2);
      expect(f.confirmed).toHaveBeenCalledTimes(1);
    } finally {
      await f.cleanup();
    }
  });
  it("lists a changed path when the source itself is moved elsewhere", async () => {
    const { f, send } = await moveWithRefusal();
    try {
      f.store.locations.find((n) => n.id === "5")!.parent_id = "2";
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toContain(
        "Location: Binders / Empty binder (was Empty binder)"
      );
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      await f.cleanup();
    }
  });

  describe("a fresh read stays owed until the write succeeds", () => {
    const keyOf = (send: { mock: { calls: unknown[][] } }, n: number) =>
      (send.mock.calls[n][1] as { idempotencyKey: string }).idempotencyKey;
    it("reads again after another parent is chosen, so a second change to the source is seen", async () => {
      const { f, send } = await moveWithRefusal();
      const read = vi.spyOn(f.reader, "locations");
      try {
        f.store.locations.splice(
          f.store.locations.findIndex((n) => n.id === "7"),
          1
        );
        await press("enter", f);
        expect(retryButton().disabled).toBe(true);
        await choose("2");
        addCopy(f.store);
        const reads = read.mock.calls.length;
        await press("enter", f);
        expect(read.mock.calls.length).toBe(reads + 1);
        expect(send).toHaveBeenCalledTimes(1);
        expect(alertEl().textContent).toContain(
          "Copies: 1 copy (was 0 copies)"
        );
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toMatchObject({
          parentId: "2",
          parentVersion: 1,
        });
      } finally {
        await f.cleanup();
      }
    });
    it("reads again after the name is edited, so a change to the Location is seen", async () => {
      const f = await open("rename");
      const send = vi.spyOn(f.writer, "editLocation");
      send.mockRejectedValueOnce(new CollectionError("STALE_LOCATION"));
      try {
        await act(async () => {
          f.submit();
          await vi.runAllTimersAsync();
        });
        expect(send).toHaveBeenCalledTimes(1);
        await typeInto("New Name", "Another name");
        renameSource(f.store);
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(1);
        expect(alertEl().textContent).toContain(
          "Location: Spare binder (was Empty binder)"
        );
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toMatchObject({ name: "Another name" });
      } finally {
        await f.cleanup();
      }
    });
    it("reads again after another Location is picked and a new step begun", async () => {
      const { f, send } = await moveWithRefusal();
      try {
        f.store.locations.splice(
          f.store.locations.findIndex((n) => n.id === "5"),
          1
        );
        await press("enter", f);
        expect(document.querySelector("form")).toBe(null);
        await clickButton("Binders");
        await chooseAction("Rename");
        await typeInto("New Name", "Folders");
        // The Location is renamed elsewhere before the collector confirms.
        f.store.locations.find((n) => n.id === "2")!.name = "Albums";
        const read = vi.spyOn(f.reader, "locations");
        await press("enter", f);
        expect(read).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(1);
        expect(alertEl().textContent).toContain("Location: Albums");
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1][0]).toMatchObject({
          id: "2",
          name: "Folders",
        });
      } finally {
        await f.cleanup();
      }
    });
    it("still reads first after a later error that is not a tree change", async () => {
      const { f, send } = await moveWithRefusal();
      const read = vi.spyOn(f.reader, "locations");
      try {
        send.mockRejectedValueOnce(
          new CollectionError("LOCATION_NAME_CONFLICT")
        );
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(2);
        const reads = read.mock.calls.length;
        await press("enter", f);
        expect(read.mock.calls.length).toBe(reads + 1);
        expect(send).toHaveBeenCalledTimes(3);
        expect(keyOf(send, 2)).not.toBe(keyOf(send, 1));
      } finally {
        await f.cleanup();
      }
    });
    it("sends nothing from a refused attempt when the refresh fails, and reads before a new key", async () => {
      const { f, send } = await moveWithRefusal({ failFirstRead: true });
      const read = vi.spyOn(f.reader, "locations");
      try {
        expect(alertEl().textContent).toBe(LOCATION_RELOAD_FAILED_MESSAGE);
        const reads = read.mock.calls.length;
        await press("enter", f);
        expect(read.mock.calls.length).toBe(reads + 1);
        expect(send).toHaveBeenCalledTimes(2);
        expect(keyOf(send, 1)).not.toBe(keyOf(send, 0));
      } finally {
        await f.cleanup();
      }
    });
    it("retries a command whose answer was lost with its own key and no read in between", async () => {
      const { f, send } = await moveWithRefusal();
      const read = vi.spyOn(f.reader, "locations");
      try {
        shownChanges[0][1](f.store, 1);
        await press("enter", f);
        // A changed read is shown and nothing is sent.
        expect(send).toHaveBeenCalledTimes(1);
        send.mockRejectedValueOnce(new Error("connection lost"));
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(2);
        expect(f.confirmed).not.toHaveBeenCalled();
        const reads = read.mock.calls.length;
        // Choices cannot change what is retried.
        expect(document.querySelector("select")!.disabled).toBe(true);
        await press("enter", f);
        expect(read.mock.calls.length).toBe(reads);
        expect(send).toHaveBeenCalledTimes(3);
        expect(send.mock.calls[2][0]).toEqual(send.mock.calls[1][0]);
        expect(keyOf(send, 2)).toBe(keyOf(send, 1));
        expect(send.mock.calls[1][0]).toMatchObject({ parentVersion: 1 });
        expect(f.confirmed).toHaveBeenCalledTimes(1);
        expect(f.confirmed.mock.calls[0][1]).toBe("Moved Empty binder.");
      } finally {
        await f.cleanup();
      }
    });
    it("never replays a reused key, and the next explicit submit reads first and takes a new key", async () => {
      const f = await open("rename");
      const send = vi.spyOn(f.writer, "editLocation");
      const read = vi.spyOn(f.reader, "locations");
      send.mockRejectedValueOnce(new CollectionError("IDEMPOTENCY_KEY_REUSED"));
      try {
        await act(async () => {
          f.submit();
          await vi.runAllTimersAsync();
        });
        expect(send).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledTimes(0);
        expect(alertEl().textContent).toBe(
          locationError(
            new CollectionError("IDEMPOTENCY_KEY_REUSED"),
            "",
            "move"
          )
        );
        await press("enter", f);
        expect(read).toHaveBeenCalledTimes(1);
        expect(send).toHaveBeenCalledTimes(2);
        expect(keyOf(send, 1)).not.toBe(keyOf(send, 0));
      } finally {
        await f.cleanup();
      }
    });
    it("pauses when a destination is replaced by another Location with the same displayed path", async () => {
      const { f, send } = await moveWithRefusal();
      try {
        // The Archive is replaced by another Location with the same name.
        f.store.locations.find((n) => n.id === "6")!.id = "10";
        f.store.locations.find((n) => n.id === "7")!.parent_id = "10";
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(1);
        expect(alertEl().textContent).toContain(
          "The parent Location changed. Its displayed path is still Archive / Shelf."
        );
        expect(alertEl().textContent).not.toMatch(/\b10\b/);
      } finally {
        await f.cleanup();
      }
    });
    it("says a cleared choice differs from a Location named Not chosen", async () => {
      const f = await mount("normal", "5", (store) => {
        store.locations.find((n) => n.id === "2")!.name = "Not chosen";
      });
      const send = vi.spyOn(f.writer, "editLocation");
      send.mockRejectedValueOnce(new CollectionError("STALE_LOCATION"));
      try {
        await chooseAction("Move");
        await choose("2");
        await act(async () => {
          f.submit();
          await vi.runAllTimersAsync();
        });
        f.store.locations.splice(
          f.store.locations.findIndex((n) => n.id === "2"),
          1
        );
        await press("enter", f);
        expect(send).toHaveBeenCalledTimes(1);
        expect(alertEl().textContent).toContain(
          "Previously selected “Not chosen”. Choose a parent Location."
        );
      } finally {
        await f.cleanup();
      }
    });
  });
});

describe("what the alert says in each state", () => {
  it("says the list is refreshing while the read is pending, then that it was refreshed", async () => {
    const f = await mount("location-stale", "5");
    try {
      await chooseAction("Move");
      await choose("2");
      let finish!: () => void;
      const real = f.reader.locations.bind(f.reader);
      vi.spyOn(f.reader, "locations").mockImplementation(
        (signal) =>
          new Promise((resolve, reject) => {
            finish = () => real(signal).then(resolve, reject);
          })
      );
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toBe(LOCATION_REFRESHING_MESSAGE);
      expect(alertEl().textContent).not.toContain("has been refreshed");
      await act(async () => {
        finish();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toBe(LOCATION_REVIEW_MESSAGE);
    } finally {
      await f.cleanup();
    }
  });
  it("after a reused key, never blames another tab or says to close, even when the read fails", async () => {
    const f = await open("rename");
    const send = vi.spyOn(f.writer, "editLocation");
    send.mockRejectedValueOnce(new CollectionError("IDEMPOTENCY_KEY_REUSED"));
    try {
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toContain("Reload and Retry");
      expect(alertEl().textContent).not.toMatch(/close|another tab/i);
      vi.spyOn(f.reader, "locations").mockRejectedValue(new Error("down"));
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toBe(LOCATION_RELOAD_FAILED_MESSAGE);
      expect(alertEl().textContent).not.toMatch(/close|another tab|sent/i);
    } finally {
      await f.cleanup();
    }
  });
  const claims = /another tab|elsewhere|nothing was|not applied|applied|sent/i;
  /** Holds the next Move write open so the alert can be read while it is in flight. */
  function holdNextWrite(f: Awaited<ReturnType<typeof open>>) {
    const real = f.writer.editLocation.bind(f.writer);
    const send = vi.spyOn(f.writer, "editLocation");
    let release!: () => void;
    send.mockImplementationOnce(
      (...args) =>
        new Promise((resolve, reject) => {
          release = () => real(...args).then(resolve, reject);
        })
    );
    return { send, release: () => release() };
  }
  const noAlert = () =>
    expect(document.querySelector('[role="alert"]')).toBeNull();
  it("describes only the current read: a refusal, a reused key, an edit and a failed read, then a read that works while the write is pending", async () => {
    const f = await open("move");
    const realRead = f.reader.locations.bind(f.reader);
    const send = vi.spyOn(f.writer, "editLocation");
    const read = vi.spyOn(f.reader, "locations");
    send.mockRejectedValueOnce(new CollectionError("STALE_LOCATION"));
    try {
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toBe(LOCATION_REVIEW_MESSAGE);
      // The retried command meets a reused key: its own text, with no claim about the write.
      send.mockRejectedValueOnce(new CollectionError("IDEMPOTENCY_KEY_REUSED"));
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(2);
      expect(alertEl().textContent).toBe(
        locationError(new CollectionError("IDEMPOTENCY_KEY_REUSED"), "", "move")
      );
      expect(alertEl().textContent).not.toMatch(claims);
      await choose("2");
      await choose("7");
      read.mockRejectedValueOnce(new Error("down"));
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(2);
      expect(alertEl().textContent).toBe(LOCATION_RELOAD_FAILED_MESSAGE);
      expect(retryButton().disabled).toBe(false);
      // A manual read in flight says so, and a write that follows it shows no read message.
      const held = holdNextWrite(f);
      let release!: () => void;
      read.mockImplementationOnce(
        (signal) =>
          new Promise((resolve, reject) => {
            release = () => realRead(signal).then(resolve, reject);
          })
      );
      await act(async () => {
        retryButton().click();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toBe(LOCATION_REFRESHING_MESSAGE);
      await act(async () => {
        release();
        await vi.runAllTimersAsync();
      });
      // The read worked and nothing differs: the write is in flight and no read message is up.
      expect(held.send).toHaveBeenCalledTimes(3);
      noAlert();
      await act(async () => {
        held.release();
        await vi.runAllTimersAsync();
      });
      expect(f.confirmed).toHaveBeenCalledTimes(1);
    } finally {
      await f.cleanup();
    }
  });
  it("describes only the current read in the reverse order: a reused key, a failed read, then a refusal", async () => {
    const f = await open("move");
    const realRead = f.reader.locations.bind(f.reader);
    const send = vi.spyOn(f.writer, "editLocation");
    const read = vi.spyOn(f.reader, "locations");
    send.mockRejectedValueOnce(new CollectionError("IDEMPOTENCY_KEY_REUSED"));
    try {
      await act(async () => {
        f.submit();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toBe(
        locationError(new CollectionError("IDEMPOTENCY_KEY_REUSED"), "", "move")
      );
      read.mockRejectedValueOnce(new Error("down"));
      await press("retry", f);
      expect(send).toHaveBeenCalledTimes(1);
      expect(alertEl().textContent).toBe(LOCATION_RELOAD_FAILED_MESSAGE);
      expect(alertEl().textContent).not.toMatch(claims);
      // The read works, the write is pending and no read message is up; then it is refused and the list is read.
      let refuse!: () => void;
      send.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            refuse = () => reject(new CollectionError("STALE_LOCATION"));
          })
      );
      await act(async () => {
        retryButton().click();
        await vi.runAllTimersAsync();
      });
      expect(send).toHaveBeenCalledTimes(2);
      noAlert();
      let finish!: () => void;
      read.mockImplementationOnce(
        (signal) =>
          new Promise((resolve, reject) => {
            finish = () => realRead(signal).then(resolve, reject);
          })
      );
      await act(async () => {
        refuse();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toBe(LOCATION_REFRESHING_MESSAGE);
      await act(async () => {
        finish();
        await vi.runAllTimersAsync();
      });
      expect(alertEl().textContent).toBe(LOCATION_REVIEW_MESSAGE);
      expect(alertEl().textContent).not.toMatch(claims);
      expect(f.confirmed).not.toHaveBeenCalled();
    } finally {
      await f.cleanup();
    }
  });
});
it("does not claim a Location refresh when the refusal reload fails", async () => {
  const f = await mount();
  try {
    f.create.mockRejectedValue(new CollectionError("LOCATION_NOT_FOUND"));
    vi.spyOn(f.reader, "locations").mockRejectedValue(new Error("offline"));
    await act(async () => {
      f.submit();
      await vi.runAllTimersAsync();
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      LOCATION_RELOAD_FAILED_MESSAGE
    );
    expect(document.body.textContent).not.toContain(
      "The list has been refreshed"
    );
    expect(f.confirmed).not.toHaveBeenCalled();
  } finally {
    await f.cleanup();
  }
});
