import { expect, it } from "vitest";
import type { MetadataReportView } from "../metadata_generated";
import { detailProposal } from "./reportText";

const proposing = (proposed: Record<string, unknown>) =>
  ({ proposed }) as MetadataReportView;

it("spells the Pokémon card type with its accent, and leaves other proposed values as sent", () => {
  expect(detailProposal(proposing({ category: "Pokemon" }))).toBe(
    "Card type: Pokémon"
  );
  expect(detailProposal(proposing({ name: "Pokemon", set_code: "MEW" }))).toBe(
    "Name: Pokemon, Set code: MEW"
  );
});
