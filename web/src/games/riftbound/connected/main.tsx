import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import "../../../tokens.css";
import "../../../tailwind.css";
import { forgetAddQueues } from "../../../catalog/useStoredAddQueue";
import { SIGN_IN_PATH } from "../../../public/publicRoutes";
import { GAMES } from "../../../shell/GameSwitch";
import {
  avatarImage,
  leaveDepartedAccount,
  readSession,
  requestSignOut,
  signedInUser,
  watchRestoredAccount,
  type Session,
} from "../../../shell/session";
import { RiftboundApp } from "../RiftboundApp";
import { connectedCollection } from "./collection";
import { connectedDecklists, connectedDecks, connectedWants } from "./decks";
import { riftboundImport } from "./collectionImport";
import { connectedReader } from "./reader";
import {
  getRiftboundPreferences,
  setRiftboundPreferences,
} from "../inventory_generated";

// The module web/riftbound.html loads, served at /riftbound. It reads the real Riftbound API and has no fixture fallback.
// Signed in, it also offers the collector's Collection, Locations, Decks, Want List and Collection Import, with
// Collection's display preferences on the account; signed out, the Catalog alone, whose reads the gateway refuses.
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
/** Ends the session, then opens the sign-in page, which returns here. */
async function signOut(userId: string): Promise<boolean> {
  if (!(await requestSignOut())) return false;
  // Off the page first: queued cards would otherwise make the browser ask before leaving, and sign-out never asks.
  flushSync(() => root.render(null));
  forgetAddQueues();
  leaveDepartedAccount(userId);
  location.replace(`${SIGN_IN_PATH}?next=${GAMES.riftbound.path}`);
  return true;
}

let shown: string | null = null;
/** Shows the page for whoever `session` names; signed out when it is null. */
function show(session: Session | null) {
  shown = session && signedInUser(session);
  const owner = shown;
  root.render(
    <RiftboundApp
      reader={reader}
      {...(owner ? signedInAdapters(owner) : {})}
      account={
        owner
          ? {
              email: session?.email ?? null,
              name: session?.name ?? null,
              image: avatarImage(session?.image),
              onSignOut: () => signOut(owner),
            }
          : undefined
      }
    />
  );
}
void readSession()
  .catch(() => null)
  .then(show);
watchRestoredAccount(() => shown, show);
