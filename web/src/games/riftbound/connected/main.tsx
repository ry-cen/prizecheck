import { createRoot } from "react-dom/client";
import "../../../tokens.css";
import "../../../tailwind.css";
import { RiftboundApp } from "../RiftboundApp";
import { connectedCollection } from "./collection";
import { connectedDecklists, connectedDecks, connectedWants } from "./decks";
import { riftboundImport } from "./collectionImport";
import { connectedReader } from "./reader";
import {
  getRiftboundPreferences,
  setRiftboundPreferences,
} from "../inventory_generated";

/** The signed-in collector's id, or null when signed out or the session can't be read. */
async function signedInUser(): Promise<string | null> {
  try {
    const response = await fetch("/auth/session", {
      credentials: "same-origin",
    });
    const session = (await response.json()) as {
      signedIn?: boolean;
      userId?: string | null;
    };
    return session.signedIn && session.userId ? session.userId : null;
  } catch {
    return null;
  }
}

// This HTML is a dev-server entry only, absent from the production Rollup inputs. It reads the real Riftbound API and
// has no fixture fallback. Signed in, it also offers the collector's Collection, Locations, Decks, Want List and
// Collection Import, with Collection's display preferences on the account; signed out, the Catalog alone, whose reads
// the gateway refuses.
const root = createRoot(document.getElementById("root")!);
const reader = connectedReader();
function signedInAdapters(owner: string) {
  const adapters = connectedCollection(owner);
  return {
    ...adapters,
    decks: connectedDecks(owner),
    wants: connectedWants(owner),
    decklists: connectedDecklists(owner),
    imports: riftboundImport(adapters.collection, reader),
    preferences: {
      read: getRiftboundPreferences,
      write: setRiftboundPreferences,
    },
  };
}
void signedInUser().then((owner) =>
  root.render(
    <RiftboundApp reader={reader} {...(owner ? signedInAdapters(owner) : {})} />
  )
);
