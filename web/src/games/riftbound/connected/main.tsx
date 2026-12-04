import { createRoot } from "react-dom/client";
import "../../../tokens.css";
import "../../../tailwind.css";
import { RiftboundApp } from "../RiftboundApp";
import { connectedCollection } from "./collection";
import { connectedDecklists, connectedDecks, connectedWants } from "./decks";
import { connectedReader } from "./reader";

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
// has no fixture fallback. Signed in, it also offers the collector's Collection, Locations, Decks and Want List; signed
// out, the Catalog alone, whose reads the gateway refuses.
const root = createRoot(document.getElementById("root")!);
void signedInUser().then((owner) =>
  root.render(
    <RiftboundApp
      reader={connectedReader()}
      {...(owner
        ? {
            ...connectedCollection(owner),
            decks: connectedDecks(owner),
            wants: connectedWants(owner),
            decklists: connectedDecklists(owner),
          }
        : {})}
    />
  )
);
