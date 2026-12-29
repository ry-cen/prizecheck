import { expect, it, vi } from "vitest";
import { isPublished } from "./DeleteLinkNotice";
import {
  finishLastChange,
  type OwnedPublication,
  type PublicationClient,
} from "./publication";

class PublicationError extends Error {
  constructor(
    public status: number,
    public code: string
  ) {
    super(code);
  }
}

const publication = (over: Partial<OwnedPublication> = {}) => ({
  token: "old",
  version: 1,
  title: "Mine",
  visibility: "listed",
  deck_id: "deck",
  projection_pending: true,
  ...over,
});

/** A client that only reads and changes visibility: any other command, a revoke included, throws. */
function client(publications: OwnedPublication[], answer?: Error) {
  const setPublishedDeckVisibility = vi.fn(async (..._: unknown[]) => {
    if (answer) throw answer;
  });
  return {
    setPublishedDeckVisibility,
    use: {
      getOwnedPublications: async () => ({ publications }),
      setPublishedDeckVisibility,
      PublicationError,
    } as unknown as PublicationClient,
  };
}
const ofDeck = (owned: OwnedPublication) => owned.deck_id === "deck";

it("sends the visibility the publication has now, by its own link", async () => {
  const { use, setPublishedDeckVisibility } = client([
    publication({ token: "other", deck_id: "another" }),
    publication({ visibility: "unlisted" }),
  ]);
  expect(await finishLastChange(use, ofDeck)).toBe("current");
  expect(setPublishedDeckVisibility.mock.calls).toEqual([
    ["old", expect.objectContaining({ visibility: "unlisted" })],
  ]);
});

it("counts the refusal of a revoked link as finished", async () => {
  const { use } = client(
    [publication()],
    new PublicationError(409, "PUBLICATION_REVOKED")
  );
  expect(await finishLastChange(use, ofDeck)).toBe("revoked");
});

it("sends nothing when another tab finished it and published again", async () => {
  const { use, setPublishedDeckVisibility } = client([
    publication({ token: "new", projection_pending: false }),
  ]);
  expect(await finishLastChange(use, ofDeck)).toBe("current");
  expect(setPublishedDeckVisibility).not.toHaveBeenCalled();
});

it.each([
  ["Deck", ofDeck],
  ["link", (owned: OwnedPublication) => owned.token === "old"],
])(
  "says a link is revoked once it's no longer listed, by %s",
  async (_, mine) => {
    const { use, setPublishedDeckVisibility } = client([
      publication({ token: "other", deck_id: "another" }),
    ]);
    expect(await finishLastChange(use, mine)).toBe("revoked");
    expect(setPublishedDeckVisibility).not.toHaveBeenCalled();
  }
);

it("fails when the public page still can't be written", async () => {
  const outage = new PublicationError(503, "PUBLICATION_UNAVAILABLE");
  const { use } = client([publication()], outage);
  await expect(finishLastChange(use, ofDeck)).rejects.toBe(outage);
});

it("warns before deleting a Deck whose revoke hasn't finished, as for a published one", () => {
  const read = (projection_pending: boolean) =>
    isPublished({
      kind: "ready",
      status: {
        token: null,
        version: null,
        title: null,
        visibility: null,
        projection_pending,
      },
    });
  expect(read(true)).toBe(true);
  expect(read(false)).toBe(false);
});
