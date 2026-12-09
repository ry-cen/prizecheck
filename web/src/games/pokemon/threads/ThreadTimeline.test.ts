// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  getThreadDetail,
  SocialError,
  sendThreadMessage,
  getThreadTimeline,
} from "../../../social_generated";
import { ThreadTimeline } from "./ThreadTimeline";
vi.mock("../../../social_generated", async (original) => ({
  ...(await original<typeof import("../../../social_generated")>()),
  getThreadDetail: vi.fn(async () => ({
    can_message: true,
    live_offer: { other: { display_name: "Misty" } },
  })),
  getThreadTimeline: vi.fn(async () => ({
    you_are: "low",
    items: [],
    next_before: null,
  })),
  sendThreadMessage: vi.fn(),
  readThread: vi.fn(async () => ({ read: false })),
}));
it.each([
  ["UNKNOWN", "Couldn't confirm it was sent. Check your connection and retry."],
  [
    "MESSAGE_RATE_LIMITED",
    "You're sending messages quickly. Try again in a few minutes.",
  ],
  ["MESSAGE_TOO_LONG", "Messages can be up to 1,000 characters."],
])(
  "keeps the draft and states the actionable %s refusal",
  async (code, text) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(sendThreadMessage).mockRejectedValue(
      code === "UNKNOWN" ? new TypeError("offline") : new SocialError(429, code)
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(h(ThreadTimeline, { kind: "trade", id: "item" }))
      );
      const field = host.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value"
        )!.set!.call(field, "One more");
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        host
          .querySelector("form")!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true })
          )
      );
      expect(host.querySelector('[role="alert"]')?.textContent).toBe(text);
      expect(field.value).toBe("One more");
      expect(field.disabled).toBe(false);
      if (code === "UNKNOWN") {
        const command = vi.mocked(sendThreadMessage).mock.calls.at(-1)![2];
        await act(async () =>
          host
            .querySelector("form")!
            .dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true })
            )
        );
        expect(vi.mocked(sendThreadMessage).mock.calls.at(-1)![2]).toEqual(
          command
        );
      }
      expect(sendThreadMessage).toHaveBeenLastCalledWith(
        "trade",
        "item",
        expect.objectContaining({ body: "One more" })
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
      vi.clearAllMocks();
    }
  }
);
it("reads a known command's new timeline without needing a pulse change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getThreadTimeline)
    .mockResolvedValueOnce({ you_are: "low", items: [], next_before: null })
    .mockResolvedValueOnce({
      you_are: "low",
      items: [
        {
          kind: "event",
          at: "2026-11-04T10:00:00Z",
          cursor: "new",
          event: {
            id: "event",
            round_id: "offer",
            actor: null,
            at: "2026-11-04T10:00:00Z",
            kind: "accepted",
          },
        },
      ],
      next_before: null,
    });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        h(ThreadTimeline, { kind: "trade", id: "item", revision: "offer:1" })
      )
    );
    expect(host.querySelectorAll("ol li")).toHaveLength(0);
    await act(async () =>
      root.render(
        h(ThreadTimeline, { kind: "trade", id: "item", revision: "offer:2" })
      )
    );
    expect(getThreadTimeline).toHaveBeenCalledTimes(2);
    expect(host.querySelector("ol")?.textContent).toBe("Agreed");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("S2-03: removed Editions and same-name variants keep public identities across earlier pages and live-offer changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const at = "2026-11-04T12:00:00Z",
    old = "2026-11-03T12:00:00Z";
  vi.mocked(getThreadTimeline)
    .mockResolvedValueOnce({
      you_are: "low",
      items: [
        {
          kind: "event",
          at,
          cursor: "latest",
          event: {
            id: "latest-event",
            round_id: "private-round",
            actor: "high",
            kind: "countered",
            at,
            data: {
              lines: [
                { giver: "high", edition_id: "arven", from_qty: 0, to_qty: 1 },
              ],
            },
            editions: [
              {
                edition_id: "arven",
                name: "Arven",
                set_code: "SVI",
                collector_number: "166",
                variant_label: "Normal",
              },
            ],
          },
        },
      ],
      next_before: "earlier",
    })
    .mockResolvedValueOnce({
      you_are: "low",
      items: [
        {
          kind: "event",
          at: old,
          cursor: "old",
          event: {
            id: "old-event",
            round_id: "private-round",
            actor: "high",
            kind: "countered",
            at: old,
            data: {
              lines: [
                {
                  giver: "high",
                  edition_id: "removed-edition",
                  from_qty: 1,
                  to_qty: 0,
                },
                {
                  giver: "high",
                  edition_id: "different-edition",
                  from_qty: 0,
                  to_qty: 1,
                },
              ],
            },
            editions: [
              {
                edition_id: "removed-edition",
                name: "Iono",
                set_code: "PAL",
                collector_number: "185",
                variant_label: "Normal",
              },
              {
                edition_id: "different-edition",
                name: "Iono",
                set_code: "PAL",
                collector_number: "254",
                variant_label: "Reverse Holo",
              },
            ],
          },
        },
      ],
      next_before: null,
    });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        h(ThreadTimeline, {
          kind: "trade",
          id: "item",
          editionNames: { arven: "Arven" },
        })
      )
    );

    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "Show earlier")!
        .click()
    );
    expect(getThreadTimeline).toHaveBeenLastCalledWith(
      "trade",
      "item",
      "earlier"
    );
    const labels = host.querySelector("ol")?.textContent;
    expect(labels).toContain("Removed 1 Iono (PAL 185)");
    expect(labels).toContain("Added 1 Arven (SVI 166)");
    expect(labels).toContain("Added 1 Iono (PAL 254, Reverse Holo)");
    await act(async () =>
      root.render(
        h(ThreadTimeline, { kind: "trade", id: "item", editionNames: {} })
      )
    );
    expect(host.querySelector("ol")?.textContent).toBe(labels);
    for (const id of [
      "removed-edition",
      "different-edition",
      "private-round",
      "source-only",
    ])
      expect(labels).not.toContain(id);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("keeps an oversized pasted draft intact for explicit validation without posting a truncated message", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(h(ThreadTimeline, { kind: "trade", id: "item" }))
    );
    const field = host.querySelector("textarea")!;
    expect(field.maxLength < 0 || field.maxLength >= 4001).toBe(true);
    const oversized = "é".repeat(4001);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(field, oversized);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
    );
    expect(field.value).toBe(oversized);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "Messages can be up to 1,000 characters."
    );
    expect(sendThreadMessage).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});

it("keeps an authorized Send working when a background permission reply crosses the click", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const allowed = await getThreadDetail("trade", "item");
  let release!: (value: typeof allowed) => void;
  const held = new Promise<typeof allowed>((resolve) => {
    release = resolve;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const props = { kind: "trade" as const, id: "item", revision: "first" };
  try {
    await act(async () => root.render(h(ThreadTimeline, props)));
    const field = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(field, "Yes, I have three.");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const send = host.querySelector<HTMLButtonElement>(
      'button[type="submit"]'
    )!;
    send.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    vi.mocked(getThreadDetail).mockReturnValueOnce(held);
    await act(async () =>
      root.render(h(ThreadTimeline, { ...props, revision: "read-completed" }))
    );
    vi.mocked(sendThreadMessage).mockResolvedValueOnce({
      id: "message",
      from: "you",
      body: "Yes, I have three.",
      at: "2026-11-05T00:00:00Z",
    });
    const keys = vi.spyOn(crypto, "randomUUID");
    await act(async () => send.click());
    expect(sendThreadMessage).not.toHaveBeenCalled();
    expect(keys).not.toHaveBeenCalled();
    expect(send.textContent).toBe("Sending…");
    await act(async () => release(allowed));
    expect(keys).toHaveBeenCalledTimes(1);
    keys.mockRestore();
    expect(sendThreadMessage).toHaveBeenCalledTimes(1);
    expect(sendThreadMessage).toHaveBeenLastCalledWith(
      "trade",
      "item",
      expect.objectContaining({ body: "Yes, I have three." })
    );
  } finally {
    release(allowed);
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});

it.each(["trade", "loan"] as const)(
  "%s composer sends with Ctrl/Meta+Enter only",
  async (kind) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(sendThreadMessage).mockResolvedValue({} as never);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(h(ThreadTimeline, { kind, id: "shortcut" }))
      );
      const field = host.querySelector("textarea")!;
      const key = async (init: KeyboardEventInit) =>
        act(async () => {
          field.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              bubbles: true,
              cancelable: true,
              ...init,
            })
          );
        });
      await key({ ctrlKey: true });
      expect(sendThreadMessage).not.toHaveBeenCalled();
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            HTMLTextAreaElement.prototype,
            "value"
          )!.set!.call(field, "Hello");
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await key({});
        await key({ ...modifier, isComposing: true });
        await key({ ...modifier, repeat: true });
        expect(sendThreadMessage).not.toHaveBeenCalled();
        await key(modifier);
        expect(sendThreadMessage).toHaveBeenCalledWith(
          kind,
          "shortcut",
          expect.objectContaining({ body: "Hello" })
        );
        vi.mocked(sendThreadMessage).mockClear();
      }
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
      vi.clearAllMocks();
    }
  }
);

it("requires both a fine pointer and hover for the shortcut hint", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const matchMedia = vi.fn((query: string) => ({
    matches: query === "(pointer: fine)",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("matchMedia", matchMedia);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(h(ThreadTimeline, { kind: "trade", id: "item" }))
    );
    expect(matchMedia).toHaveBeenCalledWith(
      "(pointer: fine) and (hover: hover)"
    );
    expect(host.textContent).not.toMatch(/Enter to send/);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  }
});

it("shows no Retry while the chat check is open, and Retry only once the check has failed", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const allowed = await getThreadDetail("trade", "item");
  let fail!: (reason: unknown) => void;
  const held = new Promise<typeof allowed>((_, reject) => {
    fail = reject;
  });
  vi.mocked(getThreadDetail).mockReturnValueOnce(held);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const buttonNames = () =>
    [...host.querySelectorAll("button")].map((button) => button.textContent);
  try {
    await act(async () =>
      root.render(h(ThreadTimeline, { kind: "trade", id: "item" }))
    );
    // The check is still open: a neutral line, and nothing to press.
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Checking chat…"
    );
    expect(buttonNames()).not.toContain("Retry");
    await act(async () => fail(new TypeError("offline")));
    // The check failed: now, and only now, Retry is offered.
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Chat couldn't be checked."
    );
    expect(buttonNames()).toContain("Retry");
    // Pressing it starts a new check, which is neutral again until it answers.
    const again = vi.mocked(getThreadDetail);
    let release!: (value: typeof allowed) => void;
    again.mockReturnValueOnce(
      new Promise<typeof allowed>((resolve) => {
        release = resolve;
      })
    );
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === "Retry")!
        .click()
    );
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Checking chat…"
    );
    expect(buttonNames()).not.toContain("Retry");
    await act(async () => release(allowed));
    expect(host.querySelector('[role="status"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});
