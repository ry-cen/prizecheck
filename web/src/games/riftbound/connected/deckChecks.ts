import { groupUnknown, type DeckChecks } from "../deckCheck";
import { getRiftboundFormatChecks } from "../format_checks_generated";

/** The signed-in collector's Deck checks against Standard, through the Riftbound API. */
export function connectedChecks(owner: string): DeckChecks {
  return {
    owner,
    async check(deckId, asOf, signal) {
      const answer = await getRiftboundFormatChecks(deckId, asOf, signal);
      return {
        listRevision: answer.deck_list_revision,
        result: {
          status: answer.status,
          issues: groupUnknown(answer.issues),
          evaluated_on: answer.evaluated_on,
          notes: answer.notes,
        },
        disclaimer: answer.disclaimer,
      };
    },
  };
}
