import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ReactNode } from "react";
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
  type Session,
} from "../../../shell/session";
import { RestoredPage } from "../../../shell/RestoredPage";
import { signInsReturn } from "../navigation";
import { RiftboundApp } from "../RiftboundApp";
import { connectedCollection } from "./collection";
import { connectedDecklists, connectedDecks, connectedWants } from "./decks";
import { connectedChecks } from "./deckChecks";
import { riftboundImport } from "./collectionImport";
import { connectedReader } from "./reader";
import { connectedSorter } from "./sorting";
import {
  getRiftboundPreferences,
  getRiftboundSettings,
  setRiftboundPreferences,
  setRiftboundWantListCounting,
} from "../inventory_generated";

// The module web/riftbound.html loads, served at /riftbound. It reads the real Riftbound API and has no fixture fallback.
// Signed in, it also offers the collector's Collection, Locations, Decks, Want List, Collection Import, Settings and
// Friends, with Collection's display preferences on the account; signed out, the Catalog alone, whose reads the gateway
// refuses.
const root = createRoot(document.getElementById("root")!);
const reader = connectedReader();
function signedInAdapters(owner: string) {
  const adapters = connectedCollection(owner);
  return {
    ...adapters,
    sorter: connectedSorter(owner),
    decks: connectedDecks(owner),
    wants: connectedWants(owner),
    checks: connectedChecks(owner),
    decklists: connectedDecklists(owner),
    imports: riftboundImport(adapters.collection, reader),
    preferences: {
      read: getRiftboundPreferences,
      write: setRiftboundPreferences,
    },
    settings: {
      read: getRiftboundSettings,
      change: setRiftboundWantListCounting,
    },
  };
}
/** Ends the session, then opens the sign-in page, which returns here. */
async function signOut(userId: string): Promise<boolean> {
  if (!(await requestSignOut())) return false;
  // Off the page first: queued cards would otherwise make the browser ask before leaving, and sign-out never asks.
  shown = undefined;
  flushSync(() => draw(null));
  forgetAddQueues();
  leaveDepartedAccount(userId);
  location.replace(`${SIGN_IN_PATH}?next=${GAMES.riftbound.path}`);
  return true;
}

/** Whose page is on screen; undefined while it is empty: before the first session read, and after Sign Out. */
let shown: string | null | undefined;
const title = document.title;
const shownAccount = { current: { shown: () => shown, changed: show } };
function draw(page: ReactNode) {
  root.render(
    <>
      {page}
      <RestoredPage account={shownAccount} />
    </>
  );
}
/** Shows the page for whoever `session` names; signed out when it is null. */
function show(session: Session | null) {
  shown = session && signedInUser(session);
  document.title = title;
  const owner = shown;
  draw(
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
// Before anything renders, so the app opens at Settings and the return address is never in the history.
const returned = signInsReturn(location.search);
if (returned) history.replaceState(null, "", location.pathname + returned);
// RestoredPage watches from the start: the page may be left before the first read answers.
draw(null);
void readSession()
  .catch(() => null)
  .then((session) => {
    // A page brought back meanwhile has already shown whoever is signed in now.
    if (shown === undefined) show(session);
  });
