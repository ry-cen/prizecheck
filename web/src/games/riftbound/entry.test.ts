import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { RiftboundApp } from "./RiftboundApp";
import {
  collectionFixtureReader,
  collectionFixtureWriter,
} from "./local/collectionFixtures";
import type { CollectionImportPort } from "../../collectionImport/importPort";
import { useStorageLeaves } from "../../workspace/useStorageLeaves";
import { CatalogReadError } from "./catalog";
import type { CollectionReader } from "./collection";
import type { DeckWants } from "./decks";
import { ZERO } from "./quantity";
import type { WantListCountingPort } from "../../settings/WantListCountingSection";
import { deckFixture } from "./local/deckFixtures";
import { fixtureReader } from "./local/fixtures";

const collectionHash =
  "#riftbound:section=collection&location=all&collectionSearch=&view=catalog&edition=";
const decksHash =
  "#riftbound:section=decks&deck=&deckTab=deck&location=all&collectionSearch=&view=catalog&edition=";
const decksContent = () => document.querySelector("[data-decks-content]");
const catalogSearch = () =>
  document.querySelector('[aria-label="Search cards"]');
const collectionResults = () =>
  document.querySelector('section[aria-label="Collection results"]');

type Mounted = {
  dom: JSDOM;
  render: (props?: Record<string, unknown>) => Promise<void>;
  unmount: () => Promise<void>;
};
async function mount(
  hash: string,
  props: Record<string, unknown>,
  state?: unknown
): Promise<Mounted> {
  const dom = new JSDOM('<div id="root"></div>', {
    url: `http://localhost/${hash}`,
  });
  Object.defineProperty(dom.window, "matchMedia", {
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  for (const [name, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    location: dom.window.location,
    history: dom.window.history,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(name, value);
  if (state !== undefined) dom.window.history.replaceState(state, "");
  const root = createRoot(document.getElementById("root")!);
  const render = async () => {
    await act(async () =>
      root.render(createElement(RiftboundApp, props as never))
    );
  };
  await render();
  return {
    dom,
    render,
    unmount: async () => {
      await act(async () => root.unmount());
      dom.window.close();
    },
  };
}
const catalogLoaded = () =>
  /Showing \d+ of \d+ cards/.test(document.body.textContent ?? "");
const loaded = async (done: () => boolean) => {
  for (let i = 0; i < 40 && !done(); i++) await settle();
};
const settle = () => act(async () => new Promise((r) => setTimeout(r, 20)));
const popTo = async (m: Mounted, hash: string) => {
  m.dom.window.history.pushState(null, "", hash);
  await act(async () => {
    m.dom.window.dispatchEvent(new m.dom.window.PopStateEvent("popstate"));
  });
};

afterEach(() => vi.unstubAllGlobals());

describe("entry sections follow the adapters supplied", () => {
  it("shows the Catalog for a Collection address when no Collection adapter is supplied", async () => {
    const m = await mount(collectionHash, { reader: fixtureReader() });
    try {
      await settle();
      await loaded(catalogLoaded);
      expect(catalogSearch()).not.toBeNull();
      expect(catalogLoaded()).toBe(true);
      expect(collectionResults()).toBeNull();
    } finally {
      await m.unmount();
    }
  });
  it("falls back to the Catalog when Back or a popstate reaches a Collection address", async () => {
    const m = await mount("#riftbound:view=catalog", {
      reader: fixtureReader(),
    });
    try {
      await settle();
      await popTo(m, collectionHash);
      await settle();
      await loaded(catalogLoaded);
      expect(catalogSearch()).not.toBeNull();
      expect(catalogLoaded()).toBe(true);
      expect(collectionResults()).toBeNull();
    } finally {
      await m.unmount();
    }
  });
  it("keeps the Collection when a Collection adapter is supplied", async () => {
    const props = {
      reader: fixtureReader(),
      collection: collectionFixtureReader("a"),
    };
    const m = await mount(collectionHash, props);
    try {
      await settle();
      expect(collectionResults()).not.toBeNull();
      await popTo(m, "#riftbound:view=catalog");
      await popTo(m, collectionHash);
      await settle();
      expect(collectionResults()).not.toBeNull();
    } finally {
      await m.unmount();
    }
  });
});

describe("the Decks section follows the adapters supplied", () => {
  const catalogOnly = () => ({ reader: fixtureReader() });
  const withoutDecks = () => ({
    reader: fixtureReader(),
    collection: collectionFixtureReader("a"),
  });
  const withDecks = () => ({
    ...withoutDecks(),
    decks: deckFixture("a", "normal", "normal"),
  });
  it.each([
    ["no adapters", catalogOnly],
    ["a Collection but no Decks adapter", withoutDecks],
  ])("shows the Catalog for a Decks address with %s", async (_name, props) => {
    const direct = await mount(decksHash, props());
    try {
      await loaded(catalogLoaded);
      expect(catalogLoaded()).toBe(true);
      expect(decksContent()).toBeNull();
    } finally {
      await direct.unmount();
    }
    const back = await mount("#riftbound:view=catalog", props());
    try {
      await settle();
      await popTo(back, decksHash);
      await loaded(catalogLoaded);
      expect(catalogLoaded()).toBe(true);
      expect(decksContent()).toBeNull();
    } finally {
      await back.unmount();
    }
  });
  it("keeps Decks when both adapters are supplied", async () => {
    const m = await mount(decksHash, withDecks());
    try {
      await settle();
      expect(decksContent()).not.toBeNull();
      await popTo(m, "#riftbound:view=catalog");
      await popTo(m, decksHash);
      await settle();
      expect(decksContent()).not.toBeNull();
    } finally {
      await m.unmount();
    }
  });
});

describe("the Decks controls follow the same adapters as the route", () => {
  const decksButtons = () =>
    ["Main navigation", "Mobile navigation"].map((name) =>
      [...document.querySelectorAll(`nav[aria-label="${name}"] button`)].some(
        (b) => b.textContent?.trim() === "Decks"
      )
    );
  it("offers no Decks control with a Decks adapter but no Collection adapter", async () => {
    const m = await mount("#riftbound:view=catalog", {
      reader: fixtureReader(),
      decks: deckFixture("a", "normal", "normal"),
    });
    try {
      await settle();
      expect(decksButtons()).toEqual([false, false]);
    } finally {
      await m.unmount();
    }
  });
  it("offers no Decks control without a Decks adapter", async () => {
    const m = await mount("#riftbound:view=catalog", {
      reader: fixtureReader(),
      collection: collectionFixtureReader("a"),
    });
    try {
      await settle();
      expect(decksButtons()).toEqual([false, false]);
    } finally {
      await m.unmount();
    }
  });
  it("offers the Decks controls, desktop and mobile, when both adapters are supplied", async () => {
    const m = await mount("#riftbound:view=catalog", {
      reader: fixtureReader(),
      collection: collectionFixtureReader("a"),
      decks: deckFixture("a", "normal", "normal"),
    });
    try {
      await settle();
      expect(decksButtons()).toEqual([true, true]);
    } finally {
      await m.unmount();
    }
  });
});

describe("Collection Import follows the adapters supplied", () => {
  const importHash =
    "#riftbound:section=import&location=all&collectionSearch=&view=catalog&edition=";
  const noDraft = Object.assign(new Error("IMPORT_NOT_FOUND"), {
    status: 404,
    code: "IMPORT_NOT_FOUND",
  });
  /** An import with no open draft, whose screens list the Collection's own Storage Leaves. */
  function stubImport(collection: CollectionReader): CollectionImportPort {
    const unused = () => Promise.reject(new Error("not called"));
    const read = async () =>
      (await collection.locations(new AbortController().signal)).nodes;
    return {
      start: unused,
      startPaste: unused,
      current: () => Promise.reject(noDraft),
      rows: unused,
      change: unused,
      save: unused,
      skippedHref: () => "",
      usePlaces: (open) => useStorageLeaves(read, open),
      search: unused,
      finishLabel: () => "",
      finishes: [],
      maxBytes: 16 * 1024,
      text: {
        fileTooLarge: "",
        listTooLarge: "",
        unreadableFile: "",
        pasteHelp: "",
        searchPlaceholder: "",
      },
    };
  }
  const withImport = () => {
    const collection = collectionFixtureReader("a");
    return {
      reader: fixtureReader(),
      collection,
      writer: collectionFixtureWriter("a"),
      imports: stubImport(collection),
    };
  };
  const heading = () =>
    document.querySelector("[data-import-content] h1")?.textContent;
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === name
    );
  const moreActions = () =>
    document.querySelector<HTMLButtonElement>(
      '[aria-label="More Collection Actions"]'
    );
  const leaves = () =>
    [...document.querySelectorAll("[data-import-content] select option")].map(
      (o) => o.textContent
    );

  it("opens from the Collection's Import… with the collector's Locations, and Cancel goes back", async () => {
    const m = await mount(collectionHash, withImport());
    try {
      await loaded(() => !!moreActions());
      // jsdom lays nothing out, and Menu closes when its trigger is out of view.
      vi.stubGlobal(
        "getComputedStyle",
        m.dom.window.getComputedStyle.bind(m.dom.window)
      );
      vi.stubGlobal("cancelAnimationFrame", () => {});
      for (const side of ["clientWidth", "clientHeight"] as const)
        vi.spyOn(document.documentElement, side, "get").mockReturnValue(1000);
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
        new m.dom.window.DOMRect(10, 10, 30, 30)
      );
      await act(async () => moreActions()!.click());
      await act(async () => button("Import…")!.click());
      await loaded(() => leaves().length > 0);
      expect(heading()).toBe("Import Your Collection");
      expect(leaves()).toContain("Unsorted");
      // The source switch offers no Camera: Riftbound has no scanner.
      expect(
        [...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent)
      ).toEqual(["Upload a File", "Paste"]);
      expect(
        document.querySelector(
          'nav[aria-label="Main navigation"] [aria-current="page"]'
        )?.textContent
      ).toBe("Collection");
      await act(async () => button("Cancel")!.click());
      await loaded(() => !!collectionResults());
      expect(collectionResults()).not.toBeNull();
      expect(m.dom.window.location.hash).toContain("section=collection");
    } finally {
      vi.restoreAllMocks();
      await m.unmount();
    }
  });
  it.each([
    ["no import adapter", () => ({ ...withImport(), imports: undefined })],
    ["no Collection writer", () => ({ ...withImport(), writer: undefined })],
  ])(
    "shows the Collection, with no Import…, for an import address with %s",
    async (_name, props) => {
      const m = await mount(importHash, props());
      try {
        await loaded(() => !!collectionResults());
        expect(collectionResults()).not.toBeNull();
        expect(heading()).toBeUndefined();
        expect(moreActions()).toBeNull();
      } finally {
        await m.unmount();
      }
    }
  );
});

/** What Settings' shared sections read: Google linked and Discord not, a profile, and nobody blocked. */
const ANSWERS: Record<string, object> = {
  "/auth/methods": {
    providers: [
      { id: "google", name: "Google" },
      { id: "discord", name: "Discord" },
    ],
  },
  "/auth/sign-ins": {
    signIns: [{ provider: "google", linkedAt: "2026-10-01T00:00:00.000Z" }],
  },
  "/api/profile": {
    display_name: "Ash K",
    handle: "ash_k",
    handle_change_available_at: null,
    invite_token: "t",
  },
  "/api/social/blocks": { blocked: [] },
};
const stubSignIns = () =>
  vi.stubGlobal("fetch", async (path: string) => Response.json(ANSWERS[path]));

describe("Settings follows the port supplied", () => {
  beforeEach(stubSignIns);
  const settingsHash = "#riftbound:section=settings&settings=decks";
  const wantsHash = "#riftbound:section=decks&deck=&want=";
  const withWants = () => ({
    reader: fixtureReader(),
    collection: collectionFixtureReader("a"),
    writer: collectionFixtureWriter("a"),
    decks: deckFixture("a", "normal", "normal"),
    wants: {
      owner: "a",
      wantList: async () => ({
        counting: "all_at_once",
        deckId: null,
        decks: [{ id: "d-1", name: "First" }],
        sections: [],
        combined: [],
        toGet: ZERO,
        ownerRevision: 1,
        settingsRevision: 1,
        listsDigest: "d",
      }),
      wantListCost: () => Promise.reject(new Error("not called")),
      buyDeck: () => Promise.reject(new Error("not called")),
      buyWantList: () => Promise.reject(new Error("not called")),
      pickList: async () => ({ listRevision: 1, rows: [] }),
      gather: () => Promise.reject(new Error("not called")),
      surplus: async () => [],
      putAway: () => Promise.reject(new Error("not called")),
      earlierPutAway: () => Promise.reject(new Error("not called")),
    } satisfies DeckWants,
  });
  const withSettings = () => {
    const answer = { want_list_counting: "all_at_once", revision: 1 } as const;
    return {
      ...withWants(),
      settings: {
        read: async () => answer,
        change: async () => answer,
      } satisfies WantListCountingPort,
    };
  };
  const heading = () =>
    document.querySelector("[data-settings-content] h1")?.textContent;
  const section = () =>
    document.querySelector<HTMLButtonElement>("#decks button[aria-expanded]");
  const link = () =>
    [...document.querySelectorAll("a")].find(
      (a) => a.textContent === "Change it in Settings"
    );
  const tab = (name: string) =>
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="Main navigation"] button'
      ),
    ].find((b) => b.textContent === name)!;
  const press = async (element: HTMLElement) => {
    await act(async () => element.click());
    await settle();
  };

  it("shows the Catalog for a Settings address, and no link to it, without the port", async () => {
    const m = await mount(settingsHash, withWants());
    try {
      await loaded(catalogLoaded);
      expect(catalogLoaded()).toBe(true);
      expect(heading()).toBeUndefined();
      await popTo(m, wantsHash);
      await settle();
      expect(document.body.textContent).toContain("How It Counts");
      expect(link()).toBeUndefined();
    } finally {
      await m.unmount();
    }
  });
  it("opens at its Decks section from the Want List, and folded at its own address", async () => {
    const m = await mount(wantsHash, withSettings());
    try {
      await settle();
      const address = link()!.getAttribute("href")!;
      await press(link()!);
      expect(m.dom.window.location.hash).toBe(address);
      expect(heading()).toBe("Settings");
      expect(section()!.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(section()!.closest("h2"));
      await popTo(m, "#riftbound:section=settings");
      await settle();
      expect(section()!.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement?.textContent).toBe("Settings");
    } finally {
      await m.unmount();
    }
  });
  const signIns = () =>
    document.querySelector<HTMLButtonElement>(
      "#sign-ins button[aria-expanded]"
    )!;
  it("opens at Sign-Ins from a Connect's return address, with the focus on its heading", async () => {
    const m = await mount(
      "#riftbound:section=settings&settings=sign-ins",
      withSettings()
    );
    try {
      await settle();
      expect(signIns().getAttribute("aria-expanded")).toBe("true");
      expect(section()!.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(signIns().closest("h2"));
    } finally {
      await m.unmount();
    }
  });
  it("shows a failed Connect once, focused, and takes it out of the address", async () => {
    const hash = "#riftbound:section=settings&settings=sign-ins";
    const m = await mount(
      `?provider=discord&error=access_denied${hash}`,
      withSettings()
    );
    try {
      await settle();
      const alert = document.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("Sign-in was cancelled.");
      expect(document.activeElement).toBe(alert);
      expect(m.dom.window.location.search).toBe("");
      expect(m.dom.window.location.hash).toBe(hash);
    } finally {
      await m.unmount();
    }
  });
  it("drops a failed Connect the collector left Settings without seeing", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
    const m = await mount(
      "?provider=discord&error=access_denied#riftbound:section=settings&settings=sign-ins",
      withSettings()
    );
    try {
      await settle();
      expect(document.body.textContent).toContain(
        "Sign-ins are temporarily unavailable."
      );
      await press(tab("Collection"));
      expect(m.dom.window.location.search).toBe("");
      stubSignIns();
      await popTo(m, "#riftbound:section=settings&settings=sign-ins");
      await settle();
      expect(signIns().getAttribute("aria-expanded")).toBe("true");
      expect(document.body.textContent).toContain("Connected: Google");
      expect(document.body.textContent).not.toContain("Sign-in was cancelled.");
    } finally {
      await m.unmount();
    }
  });
  it.each(["Collection", "Decks", "Catalog"])(
    "marks no main tab current, and %s leaves it",
    async (name) => {
      const m = await mount(settingsHash, withSettings());
      try {
        await settle();
        expect(heading()).toBe("Settings");
        expect(document.querySelector('nav [aria-current="page"]')).toBeNull();
        await press(tab(name));
        expect(heading()).toBeUndefined();
        expect(tab(name).getAttribute("aria-current")).toBe("page");
        expect(m.dom.window.location.hash).not.toContain("settings");
      } finally {
        await m.unmount();
      }
    }
  );

  const open = (id: string) =>
    document
      .querySelector(`#${id} button[aria-expanded]`)!
      .getAttribute("aria-expanded") === "true";
  it.each([
    ["privacy", "Privacy"],
    ["blocked", "Blocked Collectors"],
  ])(
    "opens Privacy from a link to %s, with the focus on %s",
    async (section, title) => {
      const m = await mount(
        `#riftbound:section=settings&settings=${section}`,
        withSettings()
      );
      try {
        await settle();
        expect([open("privacy"), open("decks")]).toEqual([true, false]);
        const focused = document.activeElement!;
        expect(focused.tagName).toBe(section === "privacy" ? "H2" : "H3");
        expect(focused.textContent).toContain(title);
        expect(document.querySelector("#blocked")!.textContent).toBe(
          "Blocked CollectorsYou haven't blocked anyone."
        );
      } finally {
        await m.unmount();
      }
    }
  );
});

it("offers a signed-out collector a sign-in that comes back without the failed Connect", async () => {
  const hash = "#riftbound:section=settings&settings=sign-ins";
  const denied = new CatalogReadError("denied");
  const m = await mount(`?provider=discord&error=access_denied${hash}`, {
    reader: { ...fixtureReader(), list: () => Promise.reject(denied) },
  });
  try {
    await settle();
    const next = `/${hash}`;
    expect(
      [...document.querySelectorAll("a")]
        .find((a) => a.textContent === "Sign In")
        ?.getAttribute("href")
    ).toBe(`/sign-in?next=${encodeURIComponent(next)}`);
  } finally {
    await m.unmount();
  }
});

describe("history entries carry the game", () => {
  /** Every entry has an id, by which its place on the page is remembered. */
  const ID = expect.any(String);
  const props = () => ({ reader: fixtureReader() });
  it("stamps a direct load, such as a Location opened in a new tab", async () => {
    const m = await mount(collectionHash, {
      reader: fixtureReader(),
      collection: collectionFixtureReader("a"),
    });
    try {
      expect(m.dom.window.history.state).toEqual({
        game: "riftbound",
        entry: ID,
      });
    } finally {
      await m.unmount();
    }
  });
  it("stamps entries reached by native hash navigation and Back", async () => {
    const m = await mount("#riftbound:view=catalog", props());
    try {
      expect(m.dom.window.history.state).toEqual({
        game: "riftbound",
        entry: ID,
      });
      m.dom.window.location.hash = "#riftbound:view=catalog&search=a";
      await settle();
      expect(m.dom.window.history.state).toEqual({
        game: "riftbound",
        entry: ID,
      });
      m.dom.window.history.back();
      await settle();
      expect(m.dom.window.location.hash).toBe("#riftbound:view=catalog");
      expect(m.dom.window.history.state).toEqual({
        game: "riftbound",
        entry: ID,
      });
    } finally {
      await m.unmount();
    }
  });
  it("keeps same-game detail state and never overwrites another game's state", async () => {
    const detail = await mount("#riftbound:view=catalog", props(), {
      game: "riftbound",
      detail: true,
    });
    try {
      expect(detail.dom.window.history.state).toEqual({
        game: "riftbound",
        detail: true,
        entry: ID,
      });
    } finally {
      await detail.unmount();
    }
    const other = await mount("#riftbound:view=catalog", props(), {
      game: "pokemon",
    });
    try {
      expect(other.dom.window.history.state).toEqual({ game: "pokemon" });
    } finally {
      await other.unmount();
    }
    const bare = await mount("#riftbound:view=catalog", props(), {
      detail: true,
    });
    try {
      expect(bare.dom.window.history.state).toEqual({
        detail: true,
        game: "riftbound",
        entry: ID,
      });
    } finally {
      await bare.unmount();
    }
  });
});
