// @vitest-environment jsdom
import { act, createElement as h, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  SocialError,
  getTrade,
  getFriendTradeList,
  getTraderMatch,
  getTraderTradeList,
  type TradeView,
  type TradeMatchCard,
} from "../../../social_generated";
import { TradesError, counterTrade, getTradeList } from "../trades_generated";
import { ToastProvider } from "../../../ui/Toast";
import { peekProposalSeed, peekMatchProposal } from "./openProposal";
import {
  createPageEntryFocus,
  restorePageFocus,
} from "../../../shell/restorePageFocus";
import { RESTORE_WINDOW_MS } from "../../../shell/restorePageScroll";
import { useRoute, type Route } from "../../../shell/useRoute";
import { ProposalRedirect } from "./ProposalRedirect";
import { CounterPage } from "./CounterPage";
import { ProposalBuilderPage } from "./ProposalBuilderPage";
vi.mock("../../../social_generated", async (original) => ({
  ...(await original<typeof import("../../../social_generated")>()),
  getTrade: vi.fn(),
  getFriendTradeList: vi.fn(),
  getTraderMatch: vi.fn(),
  getTraderTradeList: vi.fn(),
}));
vi.mock("../trades_generated", async (original) => ({
  ...(await original<typeof import("../trades_generated")>()),
  counterTrade: vi.fn(),
  getTradeList: vi.fn(),
}));
vi.mock("./useTradeValue", async (original) => ({
  ...(await original<typeof import("./useTradeValue")>()),
  useTradeValue: () => ({ kind: "none" }),
}));
vi.mock("./openProposal", async (original) => ({
  ...(await original<typeof import("./openProposal")>()),
  peekProposalSeed: vi.fn(),
  peekMatchProposal: vi.fn(),
}));
const card = {
  edition_id: "Iono",
  name: "Iono",
  copies: "1",
  set_code: "PAL",
  set_name: "Paldea",
  collector_number: "185",
  descriptor: { finish: "normal" },
  image_url: null,
};
const original: TradeView = {
  id: "A",
  offer_id: "A",
  thread_id: "thread",
  revision: 1,
  state: "proposed",
  closed_reason: null,
  closed_by: null,
  role: "recipient",
  other: {
    collector_id: null,
    handle: null,
    trader_id: "misty",
    available: true,
    friend: true,
    display_name: "Misty",
    open_to_cash_offers: false,
  },
  countered_from: null,
  you_give: [],
  you_get: [card],
  cash: null,
  you_confirmed_swap: false,
  they_confirmed_swap: false,
  needs_you: true,
  waiting: "answer",
  section: "needs_you",
  actions: ["counter"],
  created_at: "2026-11-04T00:00:00Z",
};
const replacement: TradeView = {
  ...original,
  id: "B",
  offer_id: "B",
  revision: 2,
  you_get: [{ ...card, copies: "2" }],
};
let current: TradeView;
let root: Root, host: HTMLDivElement;
const navigate = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  );
  window.history.replaceState(null, "", "/trades/thread/counter");
  current = original;
  vi.mocked(getTrade).mockImplementation(async () => current);
  vi.mocked(getTradeList).mockResolvedValue({ cards: [], locations: [] });
  vi.mocked(getTraderTradeList).mockImplementation(async () => ({
    trader_id: "misty",
    display_name: "Misty",
    band: null,
    completed_trades: 0,
    cards: [{ ...card, copies: current === original ? "2" : "1" }],
    next_page: null,
  }));
  vi.mocked(getTraderMatch).mockResolvedValue({
    trader_id: "misty",
    display_name: "Misty",
    band: null,
    completed_trades: 0,
    open_to_cash_offers: false,
    match: null,
    you_get: [],
    you_give: [],
    more_you_get: 0,
    more_you_give: 0,
    you_get_groups: [],
    you_give_groups: [],
  });
  vi.mocked(counterTrade).mockResolvedValue(replacement);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
function button(name: string) {
  const found = [...host.querySelectorAll("button")].find(
    (b) =>
      b.textContent?.trim() === name || b.getAttribute("aria-label") === name
  );
  expect(
    found,
    `Visible button: ${name}; page: ${host.textContent}`
  ).toBeDefined();
  return found!;
}
const send = () => button("Send Counter");
const increase = () => button("Increase Iono (PAL 185) you get");
const decrease = () => button("Decrease Iono (PAL 185) you get");
async function click(b: HTMLButtonElement) {
  await act(async () => b.click());
}
async function mount(counterPage = false) {
  await act(async () =>
    root.render(
      h(ToastProvider, {
        children: counterPage
          ? h(CounterPage, { tradeId: "thread", onNavigate: navigate })
          : h(ProposalBuilderPage, {
              traderId: "misty",
              counter: original,
              onNavigate: navigate,
            }),
      })
    )
  );
}
it("recovers an obsolete FIRST inventory read through visible confirmation, matching counts and a real Send", async () => {
  current = replacement;
  vi.mocked(getTrade).mockResolvedValueOnce(original); // CounterPage read A; first inventory version check sees B.
  await mount(true);
  expect(button("I reviewed the current offer").disabled).toBe(false);
  expect(send().disabled).toBe(true);
  expect(counterTrade).not.toHaveBeenCalled();
  await click(button("I reviewed the current offer"));
  expect(send().disabled).toBe(false);
  await click(increase());
  await click(increase());
  expect(increase().disabled).toBe(true); // available1 + reserved2 = 3, never the old2 + new2 = 4.
  await click(decrease());
  await click(decrease());
  await click(send());
  expect(counterTrade).toHaveBeenCalledWith(
    "thread",
    expect.objectContaining({
      offer_id: "B",
      revision: 2,
      you_get: [{ edition_id: "Iono", quantity: "1" }],
    })
  );
});
it("recovers an initial inventory transport failure with visible Retry and then Send", async () => {
  vi.mocked(getTradeList).mockRejectedValueOnce(new TypeError("offline"));
  await mount();
  expect(host.textContent).toContain("Available copies couldn't be loaded");
  expect(send().disabled).toBe(true);
  await click(button("Retry available copies"));
  await click(increase());
  expect(send().disabled).toBe(false);
  await click(send());
  expect(counterTrade).toHaveBeenCalledTimes(1);
});
it("recovers a failed replacement fresh read without hiding Retry, the preserved draft or confirmation", async () => {
  await mount();
  await click(increase());
  vi.mocked(counterTrade).mockRejectedValueOnce(
    new TradesError(409, "OFFER_CHANGED")
  );
  vi.mocked(getTrade).mockRejectedValueOnce(new TypeError("offline"));
  await click(send());
  expect(host.textContent).toContain("The current offer couldn't be loaded");
  expect(send().disabled).toBe(true);
  current = replacement;
  await click(button("Retry current offer"));
  expect(button("I reviewed the current offer").disabled).toBe(false);
  expect(counterTrade).toHaveBeenCalledTimes(1);
  await click(button("I reviewed the current offer"));
  expect(
    host.querySelector('[role="group"][aria-label="Iono (PAL 185) you get"]')
      ?.textContent
  ).toBe("2");
  await click(decrease());
  await click(send());
  expect(vi.mocked(counterTrade).mock.calls[1][1].offer_id).toBe("B");
});
it("fences OFFER_CHANGED after Send until actual confirmation and submits only the reviewed replacement", async () => {
  await mount();
  await click(increase());
  current = replacement;
  vi.mocked(counterTrade).mockRejectedValueOnce(
    new TradesError(409, "OFFER_CHANGED")
  );
  await click(send());
  expect(send().disabled).toBe(true);
  expect(host.textContent).toContain("1 before, 2 now");
  await click(send());
  expect(counterTrade).toHaveBeenCalledTimes(1);
  await click(button("I reviewed the current offer"));
  expect(
    host.querySelector('[role="group"][aria-label="Iono (PAL 185) you get"]')
      ?.textContent
  ).toBe("2");
  await click(decrease());
  await click(send());
  expect(vi.mocked(counterTrade).mock.calls[1][1]).toMatchObject({
    offer_id: "B",
    revision: 2,
  });
});
it("retries an unknown transport outcome with an identical retained key/body and no fresh version adoption", async () => {
  await mount();
  await click(increase());
  const reads = vi.mocked(getTrade).mock.calls.length;
  vi.mocked(counterTrade).mockRejectedValueOnce(new TypeError("lost response"));
  await click(send());
  expect(send().disabled).toBe(false);
  expect(host.textContent).toContain(
    "The Counter may not have been sent. Check your connection and try again."
  );
  await click(send());
  expect(vi.mocked(counterTrade).mock.calls[1]).toEqual(
    vi.mocked(counterTrade).mock.calls[0]
  );
  expect(getTrade).toHaveBeenCalledTimes(reads);
});
it("shows a way back and no enabled Send when the current item is gone", async () => {
  vi.mocked(getTrade).mockRejectedValue(
    new SocialError(404, "TRADE_NOT_FOUND")
  );
  await mount();
  expect(host.textContent).toContain("no longer accepts an offer change");
  expect(send().disabled).toBe(true);
  expect(host.querySelector('a[href="/trades/thread"]')).not.toBeNull();
  expect(
    [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "I reviewed the current offer"
    )
  ).toBeUndefined();
  expect(counterTrade).not.toHaveBeenCalled();
});

it("keeps cached replacement terms and confirmation visible beside Retry when another check fails", async () => {
  await mount();
  await click(increase());
  current = replacement;
  vi.mocked(counterTrade).mockRejectedValueOnce(
    new TradesError(409, "OFFER_CHANGED")
  );
  await click(send());
  vi.mocked(getTrade).mockRejectedValueOnce(new TypeError("offline"));
  await click(button("Check current offer"));
  expect(host.textContent).toContain("1 before, 2 now");
  expect(button("I reviewed the current offer").disabled).toBe(false);
  expect(button("Retry current offer").disabled).toBe(false);
  expect(send().disabled).toBe(true);
  await click(button("Retry current offer"));
  await click(button("I reviewed the current offer"));
  await click(decrease());
  await click(send());
  expect(vi.mocked(counterTrade).mock.calls[1][1]).toMatchObject({
    offer_id: "B",
    revision: 2,
  });
});
it("freezes draft controls while sending, then exposes the identical-key retry after a lost response", async () => {
  await mount();
  await click(increase());
  let reject!: (cause: Error) => void;
  vi.mocked(counterTrade).mockReturnValueOnce(
    new Promise<TradeView>((_, no) => {
      reject = no;
    })
  );
  send().focus();
  await click(send());
  expect(document.activeElement).toBe(send());
  expect(send().disabled).toBe(false);
  expect(send().getAttribute("aria-disabled")).toBe("true");
  expect(increase().closest("fieldset")?.getAttribute("aria-disabled")).toBe(
    "true"
  );
  expect(increase().matches(":disabled")).toBe(false);
  expect(increase().closest("fieldset")?.className).toContain(
    "aria-disabled:[&_button]:opacity-45"
  );
  await click(increase());
  expect(
    host.querySelector('[role="group"][aria-label="Iono (PAL 185) you get"]')
      ?.textContent
  ).toBe("2");
  await act(async () => reject(new TypeError("lost response")));
  expect(send().disabled).toBe(false);
  await click(send());
  expect(vi.mocked(counterTrade).mock.calls[1]).toEqual(
    vi.mocked(counterTrade).mock.calls[0]
  );
});

it("announces a Counter as a Counter after sending", async () => {
  navigate.mockImplementationOnce((path: string) =>
    window.history.replaceState(null, "", path)
  );
  await mount();
  await click(increase());
  await click(send());
  expect(
    host.querySelector('[aria-label="Notifications"]')?.textContent
  ).toContain("Counter sent to Misty");
});
it("keeps one outcome announcement when an unavailable replay replaces the mounted new draft", async () => {
  vi.mocked(peekProposalSeed).mockReturnValue({
    give: [],
    get: [{ ...card, copies: "3", quantity: 1 }],
  });
  let finish!: (response: Response) => void;
  const fetch = vi.fn().mockReturnValue(
    new Promise<Response>((resolve) => {
      finish = resolve;
    })
  );
  vi.stubGlobal("fetch", fetch);
  await act(async () =>
    root.render(
      h(ToastProvider, {
        children: h(ProposalBuilderPage, {
          traderId: "misty",
          onNavigate: navigate,
        }),
      })
    )
  );
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(host.querySelector("output")).toBeNull();
  expect(
    host.querySelector('[role="group"][aria-label="Iono (PAL 185) you get"]')
      ?.textContent
  ).toBe("1");
  const submit = button("Send Trade Proposal");
  await act(async () => {
    submit.click();
    submit.click();
  });
  expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () =>
    finish(
      new Response(
        JSON.stringify({
          detail: {
            code: "TRADE_SEND_ALREADY_APPLIED_UNAVAILABLE",
            outcome: "already_applied",
            view: "unavailable",
          },
        }),
        { status: 409, headers: { "content-type": "application/json" } }
      )
    )
  );
  expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(host.querySelector('[role="status"]')?.textContent).toContain(
    "Your proposal was already sent. This Trade isn't available to view."
  );
  expect(host.querySelector("output")).toBeNull();
  expect(
    [...host.querySelectorAll("button")].some(
      (b) => b.textContent === "Send Trade Proposal"
    )
  ).toBe(false);
});

it.each(["sending", "retry_send"])(
  "S1-07: late GET404 during %s preserves byte-identical replay",
  async (phase) => {
    await mount();
    await click(increase());
    current = replacement;
    vi.mocked(counterTrade).mockRejectedValueOnce(
      new TradesError(409, "OFFER_CHANGED")
    );
    await click(send());
    let failCheck!: (cause: Error) => void;
    vi.mocked(getTrade).mockImplementationOnce(
      () =>
        new Promise<TradeView>((_, no) => {
          failCheck = no;
        })
    );
    await click(button("Check current offer"));
    await click(button("I reviewed the current offer"));
    await click(decrease());
    let failPost!: (cause: Error) => void;
    vi.mocked(counterTrade).mockReturnValueOnce(
      new Promise<TradeView>((_, no) => {
        failPost = no;
      })
    );
    await click(send());
    const bytes = JSON.stringify(vi.mocked(counterTrade).mock.calls[1]);
    if (phase === "retry_send")
      await act(async () => failPost(new TypeError("lost response")));
    await act(async () => failCheck(new SocialError(404, "TRADE_NOT_FOUND")));
    if (phase === "sending")
      await act(async () => failPost(new TypeError("lost response")));
    expect(send().disabled).toBe(false);
    expect(host.textContent).not.toContain(
      "This Trade no longer accepts an offer change"
    );
    await click(send());
    expect(JSON.stringify(vi.mocked(counterTrade).mock.calls[2])).toBe(bytes);
  }
);

it.each(["refusal", "edit-after-unknown"])(
  "S1-08: %s must not leave checking with no read or Retry",
  async (outcome) => {
    await mount();
    await click(increase());
    // A definitive version conflict may read the same version; explicit review is still required.
    vi.mocked(counterTrade).mockRejectedValueOnce(
      new TradesError(409, "OFFER_CHANGED")
    );
    await click(send());
    expect(button("I reviewed the current offer").disabled).toBe(false);
    let finishCheck!: (offer: TradeView) => void;
    vi.mocked(getTrade).mockImplementationOnce(
      () =>
        new Promise<TradeView>((yes) => {
          finishCheck = yes;
        })
    );
    await click(button("Check current offer"));
    // Make only the searched library fail. Selected-edition inventory still loads normally.
    vi.mocked(getTraderTradeList).mockImplementation(async (_id, opts) => {
      if (opts?.q !== undefined) throw new TypeError("library offline");
      return {
        trader_id: "misty",
        display_name: "Misty",
        band: null,
        completed_trades: 0,
        cards: [{ ...card, copies: "2" }],
        next_page: null,
      };
    });
    await click(button("I reviewed the current offer"));
    await click(increase()); // Quantity 3, so lowering to 2 still differs from the reviewed quantity 1.
    expect(send().disabled).toBe(false);
    expect(button("Retry").disabled).toBe(false);
    let refusePost!: (cause: Error) => void;
    vi.mocked(counterTrade).mockImplementationOnce(
      () =>
        new Promise<TradeView>((_, no) => {
          refusePost = no;
        })
    );
    await click(send());
    // Library stays interactive during send. Retry also starts a new selected-inventory read.
    vi.mocked(getTraderTradeList).mockResolvedValue({
      trader_id: "misty",
      display_name: "Misty",
      band: null,
      completed_trades: 0,
      cards: [{ ...card, copies: "2" }],
      next_page: null,
    });
    vi.mocked(getTrade)
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(replacement);
    await click(button("Retry"));
    // The obsolete selected read reuses the already-outstanding version check. Its result is newer
    // than the obsolete completion, but its request ID predates the selected-inventory request.
    await act(async () => finishCheck(original));
    const readsBeforeRelease = vi.mocked(getTrade).mock.calls.length;
    if (outcome === "refusal")
      await act(async () =>
        refusePost(
          new TradesError(409, "NOT_TRADEABLE", {
            edition_id: "Iono",
            side: "you_get",
            available: "2",
          })
        )
      );
    else {
      await act(async () => refusePost(new TypeError("lost response")));
      expect(send().disabled).toBe(false);
      await click(decrease()); // Explicit edit abandons exact replay and starts a fresh check.
    }
    expect(vi.mocked(getTrade).mock.calls.length).toBeGreaterThan(
      readsBeforeRelease
    );
    // A fresh same-version observation now returns through matching inventory without another confirmation.
    expect(
      [...host.querySelectorAll("button")].some(
        (b) => b.textContent?.trim() === "I reviewed the current offer"
      )
    ).toBe(false);
    if (outcome === "refusal") await click(decrease());
    expect(send().disabled).toBe(false);
    const calls = vi.mocked(counterTrade).mock.calls.length;
    await click(send());
    expect(counterTrade).toHaveBeenCalledTimes(calls + 1);
    expect(vi.mocked(counterTrade).mock.calls.at(-1)?.[1]).toMatchObject({
      offer_id: current.offer_id,
      revision: current.revision,
      you_get: [{ edition_id: "Iono", quantity: "2" }],
    });
  }
);

it.each([false, true])(
  "announces a full library card inside Cards once, then a quantity edit once (phone=%s)",
  async (phone) => {
    vi.useFakeTimers();
    const scroll = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "scrollIntoView"
    );
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    try {
      vi.mocked(window.matchMedia).mockImplementation((query) => ({
        matches: phone && query.includes("max-width"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
      const arven = {
        ...card,
        edition_id: "Arven",
        name: "Arven",
        set_code: "SVI",
        collector_number: "166",
        copies: "2",
      };
      vi.mocked(getTraderTradeList).mockResolvedValue({
        trader_id: "misty",
        display_name: "Misty",
        band: null,
        completed_trades: 0,
        cards: [arven],
        next_page: null,
      });
      vi.mocked(peekProposalSeed).mockReturnValue({
        give: [],
        get: [{ ...arven, quantity: 2 }],
      });
      await act(async () =>
        root.render(
          h(ToastProvider, {
            children: h(ProposalBuilderPage, {
              traderId: "misty",
              onNavigate: navigate,
            }),
          })
        )
      );
      const library = host.querySelector("aside")!;
      const tile = [...library.querySelectorAll("button")].find((b) =>
        b.getAttribute("aria-label")?.includes("Add to You get")
      )!;
      expect(tile).toBeDefined();
      expect(tile.getAttribute("aria-disabled")).toBe("true");
      await click(tile);
      await act(async () => {
        vi.advanceTimersByTime(60);
      });
      expect(library.querySelector('[role="status"]')?.textContent).toBe(
        "All 2 Arven (SVI 166) are in You get."
      );
      expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
      if (phone) {
        const proposalTab = [
          ...host.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
        ].find((b) => b.textContent?.startsWith("Proposal"))!;
        await click(proposalTab);
      }
      await click(button("Decrease Arven (SVI 166) you get"));
      await act(async () => {
        vi.advanceTimersByTime(60);
      });
      expect(host.querySelectorAll('[role="status"]')).toHaveLength(1);
      expect(host.querySelector('[role="status"]')?.textContent).toBe(
        "Arven (SVI 166): 1 in You get"
      );
      expect(library.querySelector('[role="status"]')).toBeNull();
    } finally {
      if (scroll)
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      vi.useRealTimers();
    }
  }
);

it.each(
  ["refusal", "edit-after-unknown"].flatMap((outcome) => [
    { outcome, changed: false, retryCheck: false },
    { outcome, changed: true, retryCheck: false },
    { outcome, changed: false, retryCheck: true },
  ])
)(
  "S1-09: quiet $outcome refreshes before Send (changed=$changed, retry=$retryCheck)",
  async ({ outcome, changed, retryCheck }) => {
    await mount();
    await click(increase());
    const reads = vi.mocked(getTrade).mock.calls.length;
    const ownReads = vi.mocked(getTradeList).mock.calls.length;
    let finish!: (offer: TradeView) => void;
    let failFresh!: (cause: Error) => void;
    vi.mocked(getTrade).mockImplementationOnce(
      () =>
        new Promise<TradeView>((resolve, reject) => {
          finish = resolve;
          failFresh = reject;
        })
    );
    vi.mocked(counterTrade).mockRejectedValueOnce(
      outcome === "refusal"
        ? new TradesError(409, "NOT_TRADEABLE", {
            edition_id: "Iono",
            side: "you_get",
            available: "1",
          })
        : new TypeError("lost response")
    );
    await click(send());
    if (outcome === "edit-after-unknown") {
      expect(send().disabled).toBe(false);
      await click(increase()); // explicit edit, still the same selected edition
    } else expect(host.textContent).toContain("can trade only 1 Iono");
    expect(vi.mocked(getTrade).mock.calls.length).toBeGreaterThan(reads);
    expect(finish).toBeTypeOf("function");
    expect(send().disabled).toBe(true);
    expect(counterTrade).toHaveBeenCalledTimes(1);
    expect(
      host.querySelector('[role="group"][aria-label="Iono (PAL 185) you get"]')
        ?.textContent
    ).toBe(outcome === "refusal" ? "2" : "3");
    if (retryCheck) {
      await act(async () => failFresh(new TypeError("fresh check offline")));
      expect(button("Retry current offer").disabled).toBe(false);
      vi.mocked(getTrade).mockImplementationOnce(
        () =>
          new Promise<TradeView>((resolve) => {
            finish = resolve;
          })
      );
      await click(button("Retry current offer"));
      expect(send().disabled).toBe(true);
    }
    current = changed ? replacement : original;
    if (!changed && outcome === "refusal")
      vi.mocked(getTraderTradeList).mockResolvedValue({
        trader_id: "misty",
        display_name: "Misty",
        band: null,
        completed_trades: 0,
        cards: [{ ...card, copies: "1" }],
        next_page: null,
      });
    await act(async () => finish(current));
    if (changed) {
      expect(send().disabled).toBe(true);
      expect(button("I reviewed the current offer").disabled).toBe(false);
      await click(send());
      expect(counterTrade).toHaveBeenCalledTimes(1);
      await click(button("I reviewed the current offer"));
      if (outcome === "refusal") await click(decrease()); // draft quantity 2 equals B; make a changed Counter
    } else {
      expect(
        [...host.querySelectorAll("button")].some(
          (b) => b.textContent?.trim() === "I reviewed the current offer"
        )
      ).toBe(false);
      if (outcome === "refusal") expect(increase().disabled).toBe(true); // refreshed cap is 2, not the previous 3
    }
    expect(vi.mocked(getTradeList).mock.calls.length).toBeGreaterThan(ownReads);
    expect(send().disabled).toBe(false);
    await click(send());
    const [first, retry] = vi.mocked(counterTrade).mock.calls;
    expect(retry[1]).toMatchObject({
      offer_id: current.offer_id,
      revision: current.revision,
      you_get: [
        {
          edition_id: "Iono",
          quantity:
            changed && outcome === "refusal"
              ? "1"
              : outcome === "refusal"
                ? "2"
                : "3",
        },
      ],
    });
    expect(retry[1].idempotency_key).not.toBe(first[1].idempotency_key);
  }
);

it.each(["initial", "refusal"] as const)(
  "marks library additions unavailable until both inventory sides are current (%s)",
  async (when) => {
    const theirs = {
      trader_id: "misty",
      display_name: "Misty",
      band: null,
      completed_trades: 0,
      cards: [
        card,
        {
          ...card,
          edition_id: "arven",
          name: "Arven",
          set_code: "SVI",
          collector_number: "166",
        },
      ],
      next_page: null,
    };
    vi.mocked(getTraderTradeList).mockResolvedValue(theirs);
    let finish!: (list: Awaited<ReturnType<typeof getTradeList>>) => void;
    const held = new Promise<Awaited<ReturnType<typeof getTradeList>>>(
      (resolve) => {
        finish = resolve;
      }
    );
    if (when === "initial") vi.mocked(getTradeList).mockReturnValueOnce(held);
    await mount(true);
    if (when === "refusal") {
      await click(increase());
      vi.mocked(getTradeList).mockReturnValueOnce(held);
      vi.mocked(counterTrade).mockRejectedValueOnce(
        new TradesError(409, "NOT_TRADEABLE", {
          edition_id: "Iono",
          side: "you_get",
          available: "1",
        })
      );
      await click(send());
    }
    const tile = [
      ...host.querySelectorAll<HTMLButtonElement>("aside button"),
    ].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Add to You get, Arven,")
    )!;
    expect(tile).toBeDefined();
    expect(tile.getAttribute("aria-disabled")).toBe("true");
    await click(tile);
    expect(tile.getAttribute("aria-label")).toContain("1 available");
    expect(counterTrade).toHaveBeenCalledTimes(when === "initial" ? 0 : 1);
    await act(async () => finish({ cards: [], locations: [] }));
    expect(tile.getAttribute("aria-disabled")).not.toBe("true");
    await click(tile);
    expect(tile.getAttribute("aria-label")).toContain("1 of 1 in You get");
    expect(send().disabled).toBe(false);
  }
);

it("keeps the Reverse Holo re-add actionable after removing its last selected copy while inventory rereads", async () => {
  const holo = {
    ...card,
    edition_id: "holo",
    name: "Arven",
    set_code: "SVI",
    collector_number: "166",
    descriptor: { finish: "reverse" },
  };
  current = { ...original, you_get: [card, holo] };
  let hold = false,
    finish!: (list: Awaited<ReturnType<typeof getTraderTradeList>>) => void;
  const list = {
    trader_id: "misty",
    display_name: "Misty",
    band: null,
    completed_trades: 0,
    cards: [{ ...card, copies: "2" }],
    next_page: null,
  };
  const held = new Promise<Awaited<ReturnType<typeof getTraderTradeList>>>(
    (resolve) => {
      finish = resolve;
    }
  );
  vi.mocked(getTraderTradeList).mockImplementation(async (_id, options) =>
    hold && options?.q === undefined ? held : list
  );
  await mount(true);
  const decreaseHolo = button("Decrease Arven (SVI 166, Reverse Holo) you get");
  hold = true;
  await click(decreaseHolo);
  const tile = [
    ...host.querySelectorAll<HTMLButtonElement>("aside button"),
  ].find((b) =>
    b
      .getAttribute("aria-label")
      ?.startsWith("Add to You get, Arven, SVI 166, Paldea, Reverse Holo,")
  )!;
  expect(tile).toBeDefined();
  expect(tile.getAttribute("aria-label")).toContain("1 available");
  expect(tile.getAttribute("aria-disabled")).toBe("true");
  await act(async () => finish(list));
  expect(tile.getAttribute("aria-disabled")).not.toBe("true");
  await click(tile);
  expect(tile.getAttribute("aria-label")).toContain("1 of 1 in You get");
  expect(
    button("Decrease Arven (SVI 166, Reverse Holo) you get").disabled
  ).toBe(false);
  expect(counterTrade).not.toHaveBeenCalled();
});

for (const interacted of [false, true])
  it(`keeps Counter entry focus through loading to the real builder (interaction: ${interacted})`, async () => {
    let resolve!: (trade: TradeView) => void;
    vi.mocked(getTrade).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    await mount(true);
    const loading = host.querySelector("h1")!;
    expect(loading.textContent).toBe("Counter");
    const stop = restorePageFocus(host, createPageEntryFocus());
    try {
      expect(loading.getAttribute("data-page-heading")).toBe("loading");
      expect(document.activeElement).toBe(document.body);
      if (interacted) window.dispatchEvent(new Event("pointerdown"));
      await act(async () => resolve(original));
      const final = host.querySelector("h1")!;
      expect(final.textContent).toBe("Counter to Misty");
      expect(final).not.toBe(loading);
      expect(document.activeElement).toBe(interacted ? document.body : final);
    } finally {
      stop();
    }
  });

it("keeps entry focus when the real proposal builder finishes its initial party read", async () => {
  let resolve!: (value: Awaited<ReturnType<typeof getTraderTradeList>>) => void;
  vi.mocked(getTraderTradeList).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  await act(async () =>
    root.render(
      h(ToastProvider, {
        children: h(ProposalBuilderPage, {
          traderId: "misty",
          onNavigate: navigate,
        }),
      })
    )
  );
  const loading = host.querySelector("h1")!;
  expect(loading.textContent).toBe("Trade Proposal");
  const stop = restorePageFocus(host, createPageEntryFocus());
  try {
    expect(loading.getAttribute("data-page-heading")).toBe("loading");
    expect(document.activeElement).toBe(document.body);
    await act(async () =>
      resolve({
        trader_id: "misty",
        display_name: "Misty",
        band: null,
        completed_trades: 0,
        cards: [],
        next_page: null,
      })
    );
    const ready = host.querySelector("h1")!;
    expect(ready.textContent).toBe("Trade Proposal to Misty");
    expect(ready).toBe(loading);
    expect(ready.hasAttribute("data-page-heading")).toBe(false);
    expect(document.activeElement).toBe(ready);
  } finally {
    stop();
  }
});

for (const interacted of [false, true])
  it(`carries entry focus from the real Handle redirect to the real proposal builder (interaction: ${interacted})`, async () => {
    window.history.replaceState(null, "", "/catalog");
    let resolve!: (
      page: Awaited<ReturnType<typeof getFriendTradeList>>
    ) => void;
    vi.mocked(getFriendTradeList).mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    let route!: Route;
    function View() {
      route = useRoute();
      const container = useRef<HTMLDivElement>(null);
      useLayoutEffect(
        () => restorePageFocus(container.current, route.focusFor()),
        [route.entry, route.path]
      );
      return h(ToastProvider, {
        children: h(
          "div",
          { ref: container },
          route.path === "/trades/new/misty_handle"
            ? h(ProposalRedirect, {
                handle: "misty_handle",
                onNavigate: route.navigate,
              })
            : route.path === "/trades/new/misty"
              ? h(ProposalBuilderPage, {
                  traderId: "misty",
                  onNavigate: route.navigate,
                })
              : null
        ),
      });
    }
    const control = document.createElement("button");
    document.body.append(control);
    try {
      await act(async () => root.render(h(View)));
      await act(async () => route.navigate("/trades/new/misty_handle"));
      const redirect = host.querySelector("h1")!;
      expect(redirect.textContent).toBe("Trade Proposal");
      expect(redirect.getAttribute("data-page-heading")).toBe("loading");
      expect(document.activeElement).toBe(document.body);
      if (interacted) control.focus();
      await act(async () =>
        resolve({
          handle: "misty_handle",
          collector_id: "misty-collector",
          completed_trades: 0,
          trader_id: "misty",
          display_name: "Misty",
          cards: [],
          next_page: null,
        })
      );
      const final = host.querySelector("h1")!;
      expect(route.path).toBe("/trades/new/misty");
      expect(final.textContent).toBe("Trade Proposal to Misty");
      expect(final).not.toBe(redirect);
      expect(document.activeElement).toBe(interacted ? control : final);
    } finally {
      control.remove();
    }
  });

it("focuses the Counter builder when its trade read resolves after the restore window", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let resolve!: (trade: TradeView) => void;
  vi.mocked(getTrade).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  await mount(true);
  const stop = restorePageFocus(host, createPageEntryFocus());
  try {
    vi.advanceTimersByTime(RESTORE_WINDOW_MS + 1000);
    await act(async () => resolve(original));
    const final = host.querySelector("h1")!;
    expect(final.textContent).toBe("Counter to Misty");
    expect(document.activeElement).toBe(final);
  } finally {
    stop();
    vi.useRealTimers();
  }
});

it.each([
  "changed",
  "changed-read-failed",
  "refused",
  "failure",
  "unknown",
  "gone",
] as const)(
  "settles focused Counter Send on a live control or notice: %s",
  async (outcome) => {
    await mount();
    await click(increase());
    let error: Error;
    if (outcome.startsWith("changed")) {
      current = replacement;
      error = new TradesError(409, "OFFER_CHANGED");
      if (outcome === "changed-read-failed")
        vi.mocked(getTrade).mockRejectedValueOnce(new TypeError("offline"));
    } else if (outcome === "gone")
      error = new TradesError(404, "TRADE_NOT_FOUND");
    else if (outcome === "unknown") error = new TypeError("lost response");
    else
      error = new TradesError(
        outcome === "failure" ? 503 : 422,
        "TOO_MANY_LINES"
      );
    vi.mocked(counterTrade).mockRejectedValueOnce(error);
    send().focus();
    await click(send());
    if (outcome === "changed")
      expect(document.activeElement).toBe(
        button("I reviewed the current offer")
      );
    else if (outcome === "changed-read-failed")
      expect(document.activeElement).toBe(button("Retry current offer"));
    else if (outcome === "gone")
      expect(document.activeElement?.getAttribute("role")).toBe("status");
    else if (outcome === "refused") {
      expect(document.activeElement).toBe(host.querySelector('[role="alert"]'));
      expect(document.activeElement?.textContent).not.toBe("");
    } else {
      expect(send().disabled).toBe(false);
      expect(document.activeElement).toBe(send());
    }
    expect(document.activeElement).not.toBe(document.body);
  }
);

it.each(["refused", "failure", "unknown", "current", "unavailable"] as const)(
  "settles focused new-proposal Send on a live control or result: %s",
  async (outcome) => {
    vi.mocked(peekProposalSeed).mockReturnValue({
      give: [],
      get: [{ ...card, copies: "3", quantity: 1 }],
    });
    const fetch = vi.fn();
    if (outcome === "unknown")
      fetch.mockRejectedValue(new TypeError("lost response"));
    else {
      const terminal = outcome === "current" || outcome === "unavailable";
      const body =
        outcome === "current"
          ? {
              outcome: "already_applied",
              view: "current",
              label: "Current Trade",
              trade: original,
            }
          : {
              detail: terminal
                ? {
                    code: "TRADE_SEND_ALREADY_APPLIED_UNAVAILABLE",
                    outcome: "already_applied",
                    view: "unavailable",
                  }
                : { code: "TOO_MANY_LINES" },
            };
      fetch.mockResolvedValue(
        new Response(JSON.stringify(body), {
          status:
            outcome === "current"
              ? 201
              : terminal
                ? 409
                : outcome === "failure"
                  ? 503
                  : 422,
          headers: { "content-type": "application/json" },
        })
      );
    }
    vi.stubGlobal("fetch", fetch);
    await act(async () =>
      root.render(
        h(ToastProvider, {
          children: h(ProposalBuilderPage, {
            traderId: "misty",
            onNavigate: navigate,
          }),
        })
      )
    );
    const submit = button("Send Trade Proposal");
    submit.focus();
    await click(submit);
    if (outcome === "current" || outcome === "unavailable")
      expect(document.activeElement).toBe(host.querySelector("h1"));
    else {
      expect(submit.disabled).toBe(false);
      expect(document.activeElement).toBe(submit);
    }
  }
);

it("does not steal focus from another live draft control when Counter Send settles", async () => {
  await mount();
  await click(increase());
  current = replacement;
  vi.mocked(counterTrade).mockRejectedValueOnce(
    new TradesError(409, "OFFER_CHANGED")
  );
  const cash = button("No cash");
  cash.focus();
  await click(send());
  expect(document.activeElement).toBe(cash);
});

it("keeps the chosen recovery focus live when confirming the changed Counter removes that control", async () => {
  await mount();
  await click(increase());
  current = replacement;
  vi.mocked(counterTrade).mockRejectedValueOnce(
    new TradesError(409, "OFFER_CHANGED")
  );
  send().focus();
  await click(send());
  expect(document.activeElement).toBe(button("I reviewed the current offer"));
  await click(button("I reviewed the current offer"));
  expect(document.activeElement).toBe(host.querySelector('[role="alert"]'));
  expect(document.activeElement?.textContent).toContain(
    "Current offer reviewed"
  );
});

function held<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function cashEdit() {
  await click(button("You pay"));
  const amount = host.querySelector<HTMLInputElement>(
    'input[inputmode="decimal"]'
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(amount, "1");
    amount.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return amount;
}
function focusControl(kind: string): HTMLElement {
  if (kind === "Increase") return increase();
  if (kind === "Decrease") return decrease();
  if (kind === "cash")
    return host.querySelector<HTMLInputElement>('input[inputmode="decimal"]')!;
  if (kind === "payer") return button("You pay");
  if (kind === "Send") return button("Send Trade Proposal");
  return host.querySelector<HTMLElement>(
    'button[aria-label^="Add to You get, Iono,"]'
  )!;
}
const theirsInventory = () => ({
  trader_id: "misty",
  display_name: "Misty",
  band: null,
  completed_trades: 0,
  cards: [{ ...card, copies: "2" }],
  next_page: null,
});
const counterFocusCases = [
  "Increase",
  "Decrease",
  "cash",
  "payer",
  "tile",
].flatMap((control) =>
  (
    [
      "changed",
      "changed-read-failed",
      "refused",
      "failure",
      "unknown",
      "gone",
    ] as const
  ).map((outcome) => ({ control, outcome }))
);
it.each(counterFocusCases)(
  "keeps focus live for a focused Counter $control after $outcome",
  async ({ control, outcome }) => {
    await mount();
    await cashEdit();
    const post = held<TradeView>();
    vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
    await click(send());
    const target = focusControl(control);
    target.focus();
    const version = held<TradeView>(),
      inventory = held<ReturnType<typeof theirsInventory>>();
    if (outcome === "changed") current = replacement;
    if (outcome === "changed-read-failed")
      vi.mocked(getTrade).mockRejectedValueOnce(new TypeError("offline"));
    if (outcome === "refused") {
      vi.mocked(getTrade).mockReturnValueOnce(version.promise);
      vi.mocked(getTraderTradeList).mockReturnValue(inventory.promise);
    }
    try {
      await act(async () =>
        post.reject(
          outcome.startsWith("changed")
            ? new TradesError(409, "OFFER_CHANGED")
            : outcome === "gone"
              ? new TradesError(404, "TRADE_NOT_FOUND")
              : outcome === "unknown"
                ? new TypeError("lost")
                : new TradesError(
                    outcome === "failure" ? 503 : 422,
                    "TOO_MANY_LINES"
                  )
        )
      );
      const expected =
        control === "Increase" && !["failure", "unknown"].includes(outcome)
          ? decrease()
          : target;
      expect(document.activeElement).toBe(expected);
      expect(document.activeElement).not.toBe(document.body);
      if (outcome === "refused") {
        await act(async () => version.resolve(original));
        expect(document.activeElement).toBe(expected);
        await act(async () => inventory.resolve(theirsInventory()));
        expect(document.activeElement).toBe(expected);
      }
    } finally {
      version.resolve(original);
      inventory.resolve(theirsInventory());
    }
  }
);

async function mountNewFocus() {
  vi.mocked(peekProposalSeed).mockReturnValue({
    get: [{ ...card, copies: "2", quantity: 1 }],
    give: [],
  });
  await act(async () =>
    root.render(
      h(ToastProvider, {
        children: h(ProposalBuilderPage, {
          traderId: "misty",
          onNavigate: navigate,
        }),
      })
    )
  );
  await cashEdit();
}
const proposalFocusCases = [
  "Increase",
  "Decrease",
  "cash",
  "tile",
  "Send",
].flatMap((control) =>
  (["refused", "failure", "unknown", "current", "unavailable"] as const).map(
    (outcome) => ({ control, outcome })
  )
);
it.each(proposalFocusCases)(
  "keeps focus live for a focused new-proposal $control after $outcome",
  async ({ control, outcome }) => {
    const response = held<Response>();
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(response.promise));
    await mountNewFocus();
    await click(button("Send Trade Proposal"));
    const target = focusControl(control);
    target.focus();
    await act(async () => {
      if (outcome === "unknown") response.reject(new TypeError("lost"));
      else
        response.resolve(
          new Response(
            JSON.stringify(
              outcome === "current"
                ? {
                    outcome: "already_applied",
                    view: "current",
                    label: "Current Trade",
                    trade: original,
                  }
                : {
                    detail:
                      outcome === "unavailable"
                        ? {
                            code: "TRADE_SEND_ALREADY_APPLIED_UNAVAILABLE",
                            outcome: "already_applied",
                            view: "unavailable",
                          }
                        : { code: "TOO_MANY_LINES" },
                  }
            ),
            {
              status:
                outcome === "current"
                  ? 201
                  : outcome === "unavailable"
                    ? 409
                    : outcome === "failure"
                      ? 503
                      : 422,
              headers: { "content-type": "application/json" },
            }
          )
        );
    });
    expect(document.activeElement).toBe(
      outcome === "current" || outcome === "unavailable"
        ? host.querySelector("h1")
        : target
    );
    expect(document.activeElement).not.toBe(document.body);
  }
);

it.each(["Increase", "Decrease"])(
  "keeps focus continuous through held checking, loading and ready: %s",
  async (control) => {
    await mount();
    await cashEdit();
    const post = held<TradeView>();
    vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
    await click(send());
    focusControl(control).focus();
    const version = held<TradeView>(),
      theirs = held<ReturnType<typeof theirsInventory>>(),
      mine = held<Awaited<ReturnType<typeof getTradeList>>>();
    vi.mocked(getTrade).mockReturnValueOnce(version.promise);
    vi.mocked(getTraderTradeList).mockReturnValue(theirs.promise);
    vi.mocked(getTradeList).mockReturnValue(mine.promise);
    try {
      await act(async () =>
        post.reject(new TradesError(422, "TOO_MANY_LINES"))
      );
      expect(increase().disabled).toBe(true);
      expect(document.activeElement).toBe(decrease());
      await act(async () => version.resolve(original));
      expect(document.activeElement).toBe(decrease());
      await act(async () => theirs.resolve(theirsInventory()));
      expect(increase().disabled).toBe(true);
      expect(document.activeElement).toBe(decrease());
      await act(async () => mine.resolve({ cards: [], locations: [] }));
      expect(increase().disabled).toBe(false);
      expect(document.activeElement).toBe(decrease());
    } finally {
      version.resolve(original);
      theirs.resolve(theirsInventory());
      mine.resolve({ cards: [], locations: [] });
    }
  }
);

it("moves a focused My Trade List tile to its list choice when a refused Counter re-reads it", async () => {
  vi.mocked(getTradeList).mockResolvedValue({
    cards: [{ ...card, places: [] }],
    locations: [],
  });
  await mount();
  await cashEdit();
  await click(button("My Trade List"));
  const post = held<TradeView>();
  vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
  await click(send());
  host
    .querySelector<HTMLElement>('button[aria-label^="Add to You give, Iono,"]')!
    .focus();
  const mine = held<Awaited<ReturnType<typeof getTradeList>>>();
  vi.mocked(getTradeList).mockReturnValue(mine.promise);
  try {
    await act(async () => post.reject(new TradesError(422, "TOO_MANY_LINES")));
    expect(document.activeElement).toBe(button("My Trade List"));
  } finally {
    await act(async () =>
      mine.resolve({ cards: [{ ...card, places: [] }], locations: [] })
    );
  }
});

it("moves an Increase focused during a background offer change to its Decrease and announces the notice", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(getTraderTradeList).mockImplementation(async (_id, options) => {
    if (options?.q !== undefined) throw new Error("library offline");
    return theirsInventory();
  });
  try {
    await mount();
    await cashEdit();
    increase().focus();
    current = replacement;
    await click(button("Retry"));
    expect(document.activeElement).toBe(decrease());
    await act(async () => vi.advanceTimersByTime(60));
    const proposalStatuses = [
      ...host.querySelectorAll('[role="status"]'),
    ].filter((e) => !e.closest('[aria-label="Current offer to review"]'));
    expect(
      proposalStatuses.some(
        (e) => e.textContent === "The offer changed. Your draft is kept."
      )
    ).toBe(true);
    expect(document.activeElement).toBe(decrease());
  } finally {
    vi.useRealTimers();
  }
});
it("announces nothing extra when focus lands in the review region", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await mount();
    await cashEdit();
    current = replacement;
    vi.mocked(counterTrade).mockRejectedValueOnce(
      new TradesError(409, "OFFER_CHANGED")
    );
    send().focus();
    await click(send());
    expect(document.activeElement).toBe(button("I reviewed the current offer"));
    await act(async () => vi.advanceTimersByTime(60));
    expect(
      [...host.querySelectorAll('[role="status"]')]
        .filter((e) => !e.closest('[aria-label="Current offer to review"]'))
        .some((e) => e.textContent === "The offer changed. Your draft is kept.")
    ).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});
it("moves a focused Increase pressed up to its cap to its Decrease", async () => {
  // One spare plus the reserved opening copy makes the intended cap two.
  vi.mocked(getTraderTradeList).mockResolvedValue({
    ...theirsInventory(),
    cards: [{ ...card, copies: "1" }],
  });
  await mount();
  increase().focus();
  await click(increase());
  expect(increase().disabled).toBe(true);
  expect(document.activeElement).toBe(decrease());
});
it("keeps taking a line out on its side heading", async () => {
  await mount();
  decrease().focus();
  await click(decrease());
  expect(document.activeElement).toBe(
    [...host.querySelectorAll("h2")].find((e) => e.textContent === "You get")
  );
});

it("moves a chosen printing's focus to the next choice, else its side heading", async () => {
  vi.mocked(peekMatchProposal).mockReturnValue(true);
  const base = await getTraderMatch("misty");
  const matched: TradeMatchCard = {
    ...card,
    need: "3",
    want_list_need: "3",
    origin: "both",
    accepts_as: "exact",
    need_groups: ["shared"],
  };
  vi.mocked(getTraderMatch).mockResolvedValue({
    ...base,
    you_get: [
      matched,
      { ...matched, edition_id: "other", collector_number: "080", copies: "2" },
    ],
    you_get_groups: [{ id: "shared", need: "3", cards: "2" }],
  });
  await act(async () =>
    root.render(
      h(ToastProvider, {
        children: h(ProposalBuilderPage, {
          traderId: "misty",
          onNavigate: navigate,
        }),
      })
    )
  );
  let choices = [
    ...host.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Choose this printing:"]'
    ),
  ];
  choices[0].focus();
  await click(choices[0]);
  expect(document.activeElement).toBe(choices[1]);
  await click(choices[1]);
  expect(document.activeElement).toBe(
    [...host.querySelectorAll("h2")].find((e) => e.textContent === "You get")
  );
});
it("moves focus from a removed library Retry to the Cards from radio", async () => {
  vi.mocked(getTraderTradeList).mockImplementation(async (_id, options) => {
    if (options?.q !== undefined) throw new Error("library offline");
    return theirsInventory();
  });
  await mount();
  const retry = button("Retry");
  retry.focus();
  const next = held<ReturnType<typeof theirsInventory>>();
  vi.mocked(getTraderTradeList).mockReturnValue(next.promise);
  try {
    await click(retry);
    expect(document.activeElement).toBe(button("Their Trade List"));
  } finally {
    await act(async () => next.resolve(theirsInventory()));
  }
});

it("does not take focus back after the collector blurs to the page", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await mount();
    await cashEdit();
    increase().focus();
    increase().blur();
    await act(async () => vi.runOnlyPendingTimers());
    const post = held<TradeView>();
    vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
    await click(send());
    current = replacement;
    await act(async () => post.reject(new TradesError(409, "OFFER_CHANGED")));
    expect(document.activeElement).toBe(document.body);
  } finally {
    vi.useRealTimers();
  }
});
it("does not take focus from a control outside the builder", async () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  try {
    await mount();
    await cashEdit();
    increase().focus();
    outside.focus();
    const post = held<TradeView>();
    vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
    await click(send());
    current = replacement;
    await act(async () => post.reject(new TradesError(409, "OFFER_CHANGED")));
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});
it("keeps the record when a window blur leaves focus on the control", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await mount();
    await cashEdit();
    increase().focus();
    increase().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await act(async () => vi.runOnlyPendingTimers());
    const post = held<TradeView>();
    vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
    await click(send());
    current = replacement;
    await act(async () => post.reject(new TradesError(409, "OFFER_CHANGED")));
    expect(document.activeElement).toBe(decrease());
  } finally {
    vi.useRealTimers();
  }
});

it.each(["changed", "refused", "current"] as const)(
  "keeps a Details dialog's focus through %s and restores or transfers it",
  async (outcome) => {
    const proto = HTMLDialogElement.prototype,
      show = Object.getOwnPropertyDescriptor(proto, "showModal"),
      close = Object.getOwnPropertyDescriptor(proto, "close");
    Object.defineProperty(proto, "showModal", {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    });
    Object.defineProperty(proto, "close", {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute("open");
      },
    });
    const rects = vi
      .spyOn(HTMLElement.prototype, "getClientRects")
      .mockImplementation(() =>
        Object.assign([new DOMRect(0, 0, 1, 1)], {
          item: () => new DOMRect(0, 0, 1, 1),
        })
      );
    try {
      const response = held<Response>(),
        post = held<TradeView>();
      if (outcome !== "current") {
        await mount();
        await cashEdit();
        vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
        await click(send());
      } else {
        vi.stubGlobal("fetch", vi.fn().mockReturnValue(response.promise));
        await mountNewFocus();
        await click(button("Send Trade Proposal"));
      }
      const details = button("Details for Iono (PAL 185)");
      details.focus();
      await click(details);
      const dialog = host.querySelector<HTMLDialogElement>("dialog[open]")!;
      expect(dialog.contains(document.activeElement)).toBe(true);
      if (outcome !== "current") {
        current = replacement;
        await act(async () =>
          post.reject(
            new TradesError(
              outcome === "changed" ? 409 : 422,
              outcome === "changed" ? "OFFER_CHANGED" : "TOO_MANY_LINES"
            )
          )
        );
        expect(dialog.contains(document.activeElement)).toBe(true);
        await act(async () =>
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
          )
        );
        expect(document.activeElement).toBe(details);
      } else {
        await act(async () =>
          response.resolve(
            new Response(
              JSON.stringify({
                outcome: "already_applied",
                view: "current",
                label: "Current Trade",
                trade: original,
              }),
              { status: 201, headers: { "content-type": "application/json" } }
            )
          )
        );
        expect(document.activeElement).toBe(host.querySelector("h1"));
      }
    } finally {
      rects.mockRestore();
      if (show) Object.defineProperty(proto, "showModal", show);
      else Reflect.deleteProperty(proto, "showModal");
      if (close) Object.defineProperty(proto, "close", close);
      else Reflect.deleteProperty(proto, "close");
    }
  }
);

it.each([
  ["changed", "The offer changed. Your draft is kept."],
  ["gone", "This Trade no longer accepts an offer change. Your draft is kept."],
  [
    "read_failed",
    "The current offer couldn't be loaded. Your draft is kept. Retry the check before sending.",
  ],
])(
  "announces %s when a live stepper owns focus outside review",
  async (phase, notice) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await mount();
      await cashEdit();
      const post = held<TradeView>();
      vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
      await click(send());
      decrease().focus();
      if (phase === "changed") current = replacement;
      if (phase === "read_failed")
        vi.mocked(getTrade).mockRejectedValueOnce(new TypeError("offline"));
      await act(async () =>
        post.reject(
          new TradesError(
            phase === "gone" ? 404 : 409,
            phase === "gone" ? "TRADE_NOT_FOUND" : "OFFER_CHANGED"
          )
        )
      );
      await act(async () => vi.advanceTimersByTime(60));
      expect(
        [...host.querySelectorAll('[role="status"]')]
          .filter((e) => !e.closest('[aria-label="Current offer to review"]'))
          .some((e) => e.textContent === notice)
      ).toBe(true);
      expect(document.activeElement).toBe(decrease());
    } finally {
      vi.useRealTimers();
    }
  }
);
it("does not take outside focus when an explicit take-out commits", async () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  try {
    await mount();
    outside.focus();
    await click(decrease());
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});

function dialogDom() {
  const proto = HTMLDialogElement.prototype;
  const show = Object.getOwnPropertyDescriptor(proto, "showModal");
  const close = Object.getOwnPropertyDescriptor(proto, "close");
  Object.defineProperty(proto, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(proto, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
  const rects = vi
    .spyOn(HTMLElement.prototype, "getClientRects")
    .mockImplementation(() =>
      Object.assign([new DOMRect(0, 0, 1, 1)], {
        item: () => new DOMRect(0, 0, 1, 1),
      })
    );
  return () => {
    rects.mockRestore();
    if (show) Object.defineProperty(proto, "showModal", show);
    else Reflect.deleteProperty(proto, "showModal");
    if (close) Object.defineProperty(proto, "close", close);
    else Reflect.deleteProperty(proto, "close");
  };
}
function observeDialogClose(dialog: HTMLDialogElement) {
  let closed = false;
  const observer = new MutationObserver((records) => {
    if (
      records.some((record) => record.attributeName === "open") &&
      !dialog.hasAttribute("open")
    )
      closed = true;
  });
  observer.observe(dialog, { attributes: true, attributeFilter: ["open"] });
  return { didClose: () => closed, stop: () => observer.disconnect() };
}
async function escapeDialog() {
  await act(async () =>
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    )
  );
}
const ownPopupCard = {
  ...card,
  edition_id: "Boss",
  name: "Boss's Orders",
  collector_number: "172",
  copies: "1",
  places: [],
};
it.each([false, true])(
  "returns focus from My Trade List Details after unchanged refusal (read resolved before Escape: %s)",
  async (resolvedBeforeEscape) => {
    const restore = dialogDom();
    const own = { cards: [ownPopupCard], locations: [] };
    const reread = held<Awaited<ReturnType<typeof getTradeList>>>();
    let closeTrace: ReturnType<typeof observeDialogClose> | undefined;
    try {
      vi.mocked(getTradeList).mockResolvedValue(own);
      await mount();
      await cashEdit();
      await click(button("My Trade List"));
      const post = held<TradeView>();
      vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
      await click(send());
      const opener = button("Details for Boss's Orders (PAL 172)");
      opener.focus();
      await click(opener);
      const dialog = host.querySelector<HTMLDialogElement>("dialog[open]")!;
      closeTrace = observeDialogClose(dialog);
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(document.body);
      vi.mocked(getTradeList).mockReturnValue(reread.promise);
      await act(async () =>
        post.reject(new TradesError(422, "TOO_MANY_LINES"))
      );
      expect(current).toBe(original);
      expect(opener.isConnected).toBe(false);
      expect(
        [...host.querySelectorAll("button[aria-label]")].some(
          (e) =>
            e.getAttribute("aria-label") ===
            "Details for Boss's Orders (PAL 172)"
        )
      ).toBe(false);
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(document.body);
      if (resolvedBeforeEscape) await act(async () => reread.resolve(own));
      await escapeDialog();
      expect(dialog.hasAttribute("open")).toBe(false);
      expect(closeTrace.didClose()).toBe(true);
      if (resolvedBeforeEscape) {
        const fresh = button("Details for Boss's Orders (PAL 172)");
        expect(fresh).not.toBe(opener);
        expect(document.activeElement).toBe(fresh);
      } else {
        expect(document.activeElement).toBe(button("My Trade List"));
        await act(async () => reread.resolve(own));
        expect(document.activeElement).toBe(button("My Trade List"));
      }
      expect(document.activeElement).not.toBe(document.body);
    } finally {
      await act(async () => reread.resolve(own));
      closeTrace?.stop();
      restore();
    }
  }
);

it("returns Keep editing to the opener's row when a background change disables it while Discard is open", async () => {
  const restore = dialogDom();
  const read = held<TradeView>();
  let route!: Route;
  function Routed() {
    route = useRoute();
    return h(ToastProvider, {
      children: h(ProposalBuilderPage, {
        traderId: "misty",
        counter: original,
        onNavigate: route.navigate,
      }),
    });
  }
  try {
    vi.mocked(getTraderTradeList).mockImplementation(async (_id, options) => {
      if (options?.q !== undefined) throw new Error("library offline");
      return theirsInventory();
    });
    await act(async () => root.render(h(Routed)));
    await cashEdit();
    vi.mocked(getTrade).mockReturnValueOnce(read.promise);
    increase().focus();
    await click(button("Retry"));
    await act(async () => route.navigate("/collection"));
    const dialog = host.querySelector<HTMLDialogElement>("dialog[open]")!;
    expect(document.activeElement).toBe(button("Keep editing"));
    current = replacement;
    await act(async () => read.resolve(replacement));
    expect(increase().disabled).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    await click(button("Keep editing"));
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(document.activeElement).toBe(decrease());
    expect(document.activeElement).not.toBe(document.body);
  } finally {
    await act(async () => read.resolve(original));
    restore();
  }
});

it("restores a proposal row card popup to its card button after a held unchanged refusal", async () => {
  const restore = dialogDom();
  let closeTrace: ReturnType<typeof observeDialogClose> | undefined;
  try {
    await mount();
    await cashEdit();
    const post = held<TradeView>();
    vi.mocked(counterTrade).mockReturnValueOnce(post.promise);
    const rowButton = host.querySelector<HTMLButtonElement>(
      "li > button[aria-labelledby]"
    )!;
    rowButton.focus();
    await click(rowButton);
    const dialog = host.querySelector<HTMLDialogElement>("dialog[open]")!;
    closeTrace = observeDialogClose(dialog);
    // Pending-send capture blocks opening proposal-row controls. Start the mocked command with the popup already open.
    await click(send());
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => post.reject(new TradesError(422, "TOO_MANY_LINES")));
    expect(current).toBe(original);
    expect(rowButton.isConnected).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);
    await escapeDialog();
    expect(dialog.hasAttribute("open")).toBe(false);
    expect(closeTrace.didClose()).toBe(true);
    expect(document.activeElement).toBe(rowButton);
  } finally {
    closeTrace?.stop();
    restore();
  }
});

it("the leave dialog says unsent changes will be discarded", async () => {
  const restore = dialogDom();
  let route!: Route;
  function Routed() {
    route = useRoute();
    return h(ToastProvider, {
      children: h(ProposalBuilderPage, {
        traderId: "misty",
        counter: original,
        onNavigate: route.navigate,
      }),
    });
  }
  try {
    await act(async () => root.render(h(Routed)));
    await cashEdit();
    await act(async () => route.navigate("/collection"));
    const dialog = host.querySelector<HTMLDialogElement>("dialog[open]")!;
    const body = dialog.textContent;
    await click(button("Keep editing"));
    expect(body).toContain(
      "Your unsent changes will be discarded. Misty's Trade Proposal stays as it was."
    );
  } finally {
    restore();
  }
});

it.each(["current", "unavailable"])(
  "does not warn for an unsent message after terminal send result %s",
  async (outcome) => {
    vi.mocked(peekProposalSeed).mockReturnValue({
      give: [],
      get: [{ ...card, copies: "3", quantity: 1 }],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify(
            outcome === "current"
              ? original
              : {
                  detail: {
                    code: "TRADE_SEND_ALREADY_APPLIED_UNAVAILABLE",
                    outcome: "already_applied",
                    view: "unavailable",
                  },
                }
          ),
          {
            status: outcome === "current" ? 201 : 409,
            headers: { "content-type": "application/json" },
          }
        )
      )
    );
    await act(async () =>
      root.render(
        h(ToastProvider, {
          children: h(ProposalBuilderPage, {
            traderId: "misty",
            onNavigate: navigate,
          }),
        })
      )
    );
    const input = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )!.set!.call(input, "Please bring these cards");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const before = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(before);
    expect(before.defaultPrevented).toBe(true);
    await click(button("Send Trade Proposal"));
    const after = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  }
);
