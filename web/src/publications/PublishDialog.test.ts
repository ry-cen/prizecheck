// @vitest-environment jsdom
import { act, createElement as h, createRef } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { publicationClient } from "../games/pokemon/publicationClient";
import { PublishDialog } from "./PublishDialog";
it("marks the empty title for initial focus and explains the publish requirement", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    h(PublishDialog, {
      client: publicationClient,
      open: true,
      onClose: () => {},
      returnFocus: createRef<HTMLElement>(),
      deckId: "deck",
      publication: {
        kind: "ready",
        status: { token: null, version: null, title: null, visibility: null },
      },
      onReload: async () => {},
      blocked: null,
      onNotLegal: () => {},
    })
  );
  const input = host.querySelector("input")!;
  expect(input.hasAttribute("data-autofocus")).toBe(true);
  expect(input.value).toBe("");
  expect(document.activeElement).not.toBe(input);
  expect(
    host.querySelector("button[type=submit]")!.hasAttribute("disabled")
  ).toBe(true);
  const help = host.querySelector(
    `[id="${input.getAttribute("aria-describedby")}"]`
  );
  expect(help?.textContent).toBe(
    "The name shown on the Published Deck. You need one to publish."
  );
});

function markup(token: string | null) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    h(PublishDialog, {
      client: publicationClient,
      open: true,
      onClose: () => {},
      returnFocus: createRef<HTMLElement>(),
      deckId: "deck",
      publication: {
        kind: "ready",
        status: token
          ? { token, version: 1, title: "Mine", visibility: "unlisted" }
          : { token: null, version: null, title: null, visibility: null },
      },
      onReload: async () => {},
      blocked: null,
      onNotLegal: () => {},
    })
  );
  return host;
}
const names = (host: HTMLElement) =>
  [...host.querySelectorAll("a, button")].map((el) => el.textContent?.trim());

it("offers Copy link beside View public snapshot once published, and not before", () => {
  expect(names(markup("tok"))).toEqual(
    expect.arrayContaining(["View Public Snapshot", "Copy Link"])
  );
  expect(names(markup(null))).not.toContain("Copy Link");
  expect(names(markup(null))).not.toContain("View Public Snapshot");
});

describe("a title the server refuses", () => {
  let root: ReturnType<typeof createRoot>;
  let host: HTMLDivElement;
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const field = () => host.querySelector("input")!;
  const alert = () => host.querySelector('[role="alert"]');

  /** Opens the dialog of a published or unpublished Deck, whose server refuses every title with `code`. */
  async function open(code: string, title: string | null = null) {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute("open", "");
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute("open");
    };
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const refuse = async () => {
      throw new publicationClient.PublicationError(422, code);
    };
    const show = (open: boolean) =>
      act(async () =>
        root.render(
          h(PublishDialog, {
            client: {
              ...publicationClient,
              publishDeck: refuse,
              republishDeck: refuse,
            },
            open,
            onClose: () => {},
            returnFocus: createRef<HTMLElement>(),
            deckId: "deck",
            publication: {
              kind: "ready",
              status: {
                token: title && "tok",
                version: title ? 1 : null,
                title,
                visibility: title && "unlisted",
              },
            },
            onReload: async () => {},
            blocked: null,
            onNotLegal: () => {},
          })
        )
      );
    await show(true);
    return show;
  }

  async function type(text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(field(), text);
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function send() {
    const button = host.querySelector<HTMLButtonElement>(
      "button[type=submit]"
    )!;
    button.focus();
    await act(async () => button.click());
  }

  it.each([
    [
      "PUBLICATION_TITLE_HAS_WEB_ADDRESS",
      'Take out the web address, or any words joined by a dot that look like one, such as "name.com".',
    ],
    [
      "PUBLICATION_TITLE_HAS_HIDDEN_CHARACTERS",
      "This title has hidden or broken characters. Clear it and type it again.",
    ],
    [
      "PUBLICATION_TITLE_HAS_MARKUP",
      "Take out < and >, and any link written as [text](address).",
    ],
    ["PUBLICATION_REQUEST_FAILED", "Use a title of 1 to 120 characters."],
  ])("says what to change for %s, at the field", async (code, message) => {
    await open(code);
    await type("Some title");
    await send();
    expect(alert()!.textContent).toBe(message);
    expect(field().getAttribute("aria-describedby")!.split(" ")).toContain(
      alert()!.id
    );
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("Some title");
    expect(host.querySelector('[role="status"]')!.textContent).toBe("");

    await type("Some titl");
    expect(alert()).toBeNull();
    expect(field().hasAttribute("aria-invalid")).toBe(false);
  });

  it("says it when republishing under the title the Deck already has, and not in the next opening", async () => {
    const show = await open(
      "PUBLICATION_TITLE_HAS_WEB_ADDRESS",
      "Cards at example.com"
    );
    await send();
    expect(alert()!.textContent).toContain("Take out the web address");
    await show(false);
    await show(true);
    expect(field().value).toBe("Cards at example.com");
    expect(alert()).toBeNull();
  });
});
