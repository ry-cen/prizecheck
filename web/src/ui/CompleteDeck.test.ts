// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { CompleteDeckButton } from "./CompleteDeck";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
});

test("Complete deck counts what the Deck needs, and reads Complete, disabled, when it needs nothing", async () => {
  const host = document.createElement("div");
  root = createRoot(host);
  const onOpen = vi.fn();
  await act(async () =>
    root!.render(h(CompleteDeckButton, { toGo: 7n, onOpen }))
  );
  const button = host.querySelector("button")!;
  expect(button.textContent).toBe("Complete deck 7");
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(onOpen).toHaveBeenCalledTimes(1);

  await act(async () =>
    root!.render(h(CompleteDeckButton, { toGo: 0n, onOpen }))
  );
  expect(host.querySelector("button")!.textContent).toBe("Complete");
  expect(host.querySelector("button")!.disabled).toBe(true);
});
