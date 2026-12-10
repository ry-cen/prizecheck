// @vitest-environment jsdom
import { act, createElement as h, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { ToastProvider, useToast } from "./Toast";
import { useRoute, type Route } from "../games/pokemon/shell/useRoute";
import { closeLayer, openLayer } from "./historyLayers";

// The real router and a real layer entry: a dialog with `history` (Delete Deck) whose caller shows a confirmation and
// then navigates. The router first takes the layer's entry down (an async Back) and only then pushes the new page, so
// the toast is drawn on the old page before the address changes.
function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const box = {} as {
    route: Route;
    kit: ReturnType<typeof useToast>;
    setOpen: (open: boolean) => void;
  };
  function Page() {
    box.kit = useToast();
    const [open, setOpen] = useState(false);
    const [token, setToken] = useState<string | null>(null);
    box.setOpen = setOpen;
    useEffect(() => {
      if (open && token === null) setToken(openLayer(() => {}));
      if (!open && token !== null) {
        closeLayer(token);
        setToken(null);
      }
    }, [open, token]);
    return null;
  }
  function App() {
    box.route = useRoute();
    return h(ToastProvider, null, h(Page, { key: "page" }));
  }
  return {
    box,
    text: () => host.querySelector("#app-toasts")?.textContent ?? "",
    render: () => act(async () => root.render(h(App))),
    async openDialog() {
      await act(async () => box.setOpen(true));
      expect(window.history.state?.prizecheckLayers ?? []).toHaveLength(1);
    },
    async cleanup() {
      await act(async () => root.unmount());
      host.remove();
      window.history.replaceState(null, "", "/");
      vi.unstubAllGlobals();
    },
  };
}

const until = (check: () => void) =>
  act(async () => void (await vi.waitFor(check, { timeout: 3000 })));

test("a confirmation shown just before its caller navigates from a dialog's layer survives that navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState({ prizecheckEntry: "deck" }, "", "/decks/1");
  const page = mount();
  try {
    await page.render();
    await page.openDialog();
    // Delete Deck: after the request settles, close the dialog, confirm, then go to the Decks index.
    await act(async () => {
      await Promise.resolve();
      page.box.setOpen(false);
      page.box.kit.show({
        message: "Deleted Mono Red. 3 cards moved to Unsorted.",
      });
      page.box.route.navigate("/decks");
    });
    expect(page.text()).toContain("Deleted Mono Red.");
    await until(() => expect(window.location.pathname).toBe("/decks"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(window.history.state?.prizecheckLayers ?? []).toHaveLength(0);
    expect(page.text()).toContain(
      "Deleted Mono Red. 3 cards moved to Unsorted."
    );
    // The next page change is not its own: it leaves then.
    await act(async () => page.box.route.navigate("/collection"));
    expect(window.location.pathname).toBe("/collection");
    expect(page.text()).toBe("");
  } finally {
    await page.cleanup();
  }
});

test("a confirmation shown with no navigation waiting still leaves on the next page change from a layer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.history.replaceState({ prizecheckEntry: "deck" }, "", "/decks/1");
  const page = mount();
  try {
    await page.render();
    await page.openDialog();
    await act(async () => {
      page.box.kit.show({ message: "Saved." });
    });
    expect(page.text()).toContain("Saved.");
    await act(async () => {
      page.box.setOpen(false);
      page.box.route.navigate("/decks");
    });
    await until(() => expect(window.location.pathname).toBe("/decks"));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(page.text()).toBe("");
  } finally {
    await page.cleanup();
  }
});
