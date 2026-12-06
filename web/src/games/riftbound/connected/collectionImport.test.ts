import { describe, expect, it } from "vitest";
import { collectionFixtureReader } from "../local/collectionFixtures";
import { fixtureReader } from "../local/fixtures";
import { riftboundImport } from "./collectionImport";

const port = riftboundImport(collectionFixtureReader("a"), fixtureReader());

describe("Riftbound Collection Import's Catalog search and finishes", () => {
  it("lists each Printing a search finds once, whatever its finishes", async () => {
    const cards = await port.search(
      "Ember Scout",
      new AbortController().signal
    );
    expect(cards).toEqual([
      {
        printing_id: "1",
        name: "Ember Scout",
        set_name: "First Light",
        collector_number: "001",
      },
      expect.objectContaining({ printing_id: "4", name: "Ember Scout" }),
    ]);
  });

  it("names a finish as the Catalog does, and the Unspecified Variant by its own name", () => {
    expect(port.finishLabel({ finish: "foil" })).toBe("Foil");
    expect(port.finishLabel({ finish: "normal" })).toBe("Normal");
    expect(
      port.finishLabel({ kind: "unspecified", label: "Unspecified Variant" })
    ).toBe("Unspecified Variant");
    expect(port.finishes.map((option) => option.label)).toEqual([
      "Normal",
      "Foil",
    ]);
  });
});

describe("Riftbound Collection Import's size limit", () => {
  it("takes a file or list up to the gateway's 5 MiB, and names 5 MB when it refuses a larger one", () => {
    expect(port.maxBytes).toBe(5 * 1024 * 1024);
    expect(port.text.fileTooLarge).toBe(
      "This file is larger than 5 MB. Split it into two files and import each one."
    );
    expect(port.text.listTooLarge).toBe(
      "This list is larger than 5 MB. Split it into two lists and import each one."
    );
  });
});
