import { expect, test } from "vitest";
import type { PublicEdition, PublicSnapshot } from "../publications_generated";
import { publishedLines } from "./publishedDeckModel";

const edition = (
  ref: string,
  quantity: string,
  position?: number
): PublicEdition => ({
  set_id: "set",
  set_name: "Set",
  collector_number: "1",
  variant: {},
  image_url: null,
  quantity,
  edition_ref: ref,
  ...(position === undefined ? {} : { position }),
});
const snapshot = (
  identities: [name: string, editions: PublicEdition[]][]
): PublicSnapshot =>
  ({
    identities: identities.map(([name, editions]) => ({
      name,
      quantity: "0",
      editions,
    })),
  }) as unknown as PublicSnapshot;
const names = (lines: ReturnType<typeof publishedLines>) =>
  lines.map(({ line }) => line.name);

test("a Published Deck shows its rows in the Deck List's order when it was published (#880)", () => {
  expect(
    names(
      publishedLines(
        snapshot([
          ["Arven", [edition("a", "4", 2)]],
          ["Iono", [edition("i", "1", 0)]],
          ["Nest Ball", [edition("n", "2", 1)]],
        ])
      )
    )
  ).toEqual(["Iono", "Nest Ball", "Arven"]);
});

test("a snapshot published before rows kept their place shows most copies first, then by name", () => {
  expect(
    names(
      publishedLines(
        snapshot([
          ["Nest Ball", [edition("n", "2")]],
          ["Iono", [edition("i", "2")]],
          ["Arven", [edition("a", "4")]],
        ])
      )
    )
  ).toEqual(["Arven", "Iono", "Nest Ball"]);
});
