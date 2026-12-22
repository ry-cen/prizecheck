import { forgetAddQueues } from "../../catalog/useStoredAddQueue";
import { accountToScrub, scrubLoanBodies } from "./loans/loanIntents";
import { pageAddress } from "./shell/keptPages";
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { getOwnerCatalogStatus, type OwnerCatalogStatus } from "./generated";
import { replacedDeckAt, replacePath } from "./decks/import/replaceList";
import { wantListPath, WANT_LIST_SEGMENT } from "./decks/wantListModel";
import { NEW_DECK_SEGMENT } from "./decks/newDeck";
import { ownerSection, ownerSectionPath } from "./owner/sections";
import { SettingsPage } from "./settings/SettingsPage";
import {
  CatalogPage,
  CollectionImportPage,
  DeckBuilderPage,
  DecksPage,
  FriendTradeListPage,
  ImportPage,
  LoansPage,
  MissingCardsPage,
  OwnerControlsPage,
  preloadInitialPage,
  ReplaceListPage,
  TradesPage,
  Workspace,
} from "./shell/lazyPages";
import { PageFrame } from "../../shell/PageFrame";
import { askForSettingsSectionAtLoad } from "../../settings/settingsNavigation";
import { Shell } from "./shell/Shell";
import { DocumentScrollbar } from "../../ui/ScrollArea";
import {
  canonicalPath,
  pageAt,
  pageDef,
  sectionAt,
  withoutTrailingSlash,
  type PageId,
} from "./shell/routes";
import { useRoute, withoutListOverlays } from "./shell/useRoute";
import { DeadEnd } from "../../public/DeadEnd";
import { LandingPage } from "./public/LandingPage";
import { LoadingScreen } from "../../public/LoadingScreen";
import { PublicLayout } from "../../public/PublicLayout";
import { PublicPageView } from "./public/PublicPageView";
import {
  DEFAULT_PATH,
  LANDING_PATH,
  publicPageAt,
  publicPageLabel,
  SIGN_IN_PATH,
} from "../../public/publicRoutes";
import { safeNext } from "../../public/nextPath";
import { EmailCodeForms, SignInScreen } from "../../public/SignIn";
import {
  clearFailureFromAddress,
  failureInAddress,
} from "../../signInMessages";
import { COLLECTION_IMPORT_PATH } from "./collectionImport/route";
import { SCANNER_PATH } from "./scanner/route";
import { forgetBorrowDrafts } from "./loans/BorrowDrafts";
import { OpenProposalProvider } from "./trades/openProposal";
import { loanPath } from "./loans/loanText";
import { FriendCollectionPage } from "./social/FriendCollectionPage";
import { friendCollectionPath, friendHandleAt } from "../../social/friendPaths";
import { friendTradeListHandleAt, tradePath } from "./trades/tradeListModel";
import { workspaceHref } from "./workspace/workspaceLink";
import "../../tokens.css";
import "../../tailwind.css";

type Session = {
  signedIn: boolean;
  userId: string | null;
  /** The signed-in email (#162); absent from older or test sessions. */
  email?: string | null;
  /** The name and picture from the latest provider sign-in (OAuth spec), for the avatar menu. */
  name?: string | null;
  image?: string | null;
};

/** The provider picture, only as an https URL. The gateway checks its host too (auth/src/sessionView.ts); this
 * second check keeps anything else out of the avatar's <img>, as dev's ProfileBadge did. */
function avatarImage(image: unknown): string | null {
  return typeof image === "string" && image.startsWith("https://")
    ? image
    : null;
}

/** An address this app shows. Any other is the not-found page. */
function isAppAddress(path: string): boolean {
  return (
    pageAt(path) !== undefined ||
    publicPageAt(path) !== null ||
    friendHandleAt(path) !== null ||
    friendTradeListHandleAt(path) !== null ||
    path === SIGN_IN_PATH ||
    canonicalPath(path) !== path
  );
}

/** The address this app shows for `path`: an old address is its new one, and one trailing slash is dropped. */
function appPath(path: string): string {
  return canonicalPath(withoutTrailingSlash(path, isAppAddress));
}

/** The site's other HTML documents (deploy/docker/nginx.conf), which open only with a page load. */
function isOtherDocument(path: string): boolean {
  return path === SCANNER_PATH || /^\/riftbound\/?$/.test(path);
}

/** Where signing in lands: a `next` inside this site, else the signed-in page being visited (a Friend's Collection or
 * Trade List included), else Collection. */
function safeDestination(): string {
  const value = new URLSearchParams(location.search).get("next");
  if (!value)
    return pageAt(canonicalPath(location.pathname)) ||
      friendHandleAt(location.pathname) !== null ||
      friendTradeListHandleAt(location.pathname) !== null
      ? `${canonicalPath(location.pathname)}${location.search}${location.hash}`
      : DEFAULT_PATH;
  const url = new URL(safeNext(value), location.origin);
  return `${appPath(url.pathname)}${url.search}${url.hash}`;
}

/** The signed-in page being visited, which a provider sign-in returns to; null at /sign-in or an address that is no
 * page. A Friend's Trade List is null here, though safeDestination() accepts it. */
function visitedPage(): string | null {
  const path = canonicalPath(location.pathname);
  return pageAt(path) || friendHandleAt(path) !== null ? path : null;
}

function App() {
  const lastUserId = useRef<string | null>(null);
  const { path, address, entry, navigate, closeOverlay, scrollFor, focusFor } =
    useRoute();
  const collectionAddress = useRef("/collection");
  const catalogAddress = useRef("/catalog");
  if (path === "/collection") collectionAddress.current = address;
  if (path === "/catalog") catalogAddress.current = address;
  const [session, setSession] = useState<Session | null>(null);
  const [ownerCatalog, setOwnerCatalog] = useState<OwnerCatalogStatus | null>(
    null
  );
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [message, setMessage] = useState("");

  // Every account exit shares this cleanup, including an ordinary sign-out.
  function transitionAccount(next: string | null) {
    const gone = accountToScrub(lastUserId.current, next);
    if (gone) {
      scrubLoanBodies(gone);
      forgetBorrowDrafts();
      forgetAddQueues();
      catalogAddress.current = "/catalog";
      // A live account switch must also discard the address currently on screen.
      if (window.location.pathname === "/catalog")
        navigate("/catalog", { replace: true, force: true });
    }
    lastUserId.current = next;
  }

  // The session and whether this user is the owner arrive together, so the shell never shows an owner-only
  // page or menu item before it knows.
  async function refresh() {
    try {
      const response = await fetch("/auth/session", {
        credentials: "same-origin",
      });
      const result = (await response.json()) as Session;
      let owner: OwnerCatalogStatus | null = null;
      if (result.signedIn) {
        try {
          owner = await getOwnerCatalogStatus();
        } catch {
          setMessage("Service temporarily unavailable. Please retry.");
        }
      }
      setOwnerCatalog(owner);
      transitionAccount(result.signedIn ? result.userId : null);
      setSession(result);
    } catch {
      setMessage("Service temporarily unavailable. Please retry.");
    }
  }
  useEffect(() => {
    void refresh();
  }, []);

  // The public pages (Discover, a Published Deck) open inside the shell (#163) signed in, and so does a Friend's
  // Collection (#250). Owner controls opened by someone else shows its heading and nothing else, as before.
  const signedIn = session?.signedIn === true;
  const publicPage = useMemo(() => publicPageAt(path), [path]);
  const isPublic = publicPage !== null;
  const friendHandle = friendHandleAt(path);
  const friendTradeHandle = friendTradeListHandleAt(path);
  const def = pageAt(path);
  const page: PageId = def ? def.id : "collection";
  const ownerShown = useRef(false);
  // New Deck (#874): /decks/new is a deck builder whose Deck doesn't exist yet. Once it is created, its address
  // replaces /decks/new and the same builder goes on under it: both share one key. No control leads from one deck
  // builder straight to /decks/new, so a new Deck's builder never takes over the last one's.
  const newDeckId = useRef<string | null>(null);
  ownerShown.current = signedIn && page === "owner";
  // Signed in, the bare origin and the sign-in address open Collection. Any other address that is no page shows
  // the not-found page inside the shell, and stays in the address bar.
  const notFound =
    signedIn &&
    !isPublic &&
    !def &&
    friendHandle === null &&
    friendTradeHandle === null &&
    path !== LANDING_PATH &&
    path !== SIGN_IN_PATH;
  useLayoutEffect(() => {
    if (signedIn && (path === LANDING_PATH || path === SIGN_IN_PATH))
      // The bare origin keeps its query and hash on the way to Collection, as the old-address rewrite did.
      navigate(
        path === LANDING_PATH
          ? `${DEFAULT_PATH}${location.search}${location.hash}`
          : DEFAULT_PATH,
        { replace: true }
      );
  }, [signedIn, path, navigate]);
  // A failure code in the address belongs to the sign-in page: signed in, it is never shown, only removed. The
  // Settings page's Sign-ins section reads and removes its own.
  useEffect(() => {
    if (signedIn && page !== "settings" && failureInAddress())
      clearFailureFromAddress();
  }, [signedIn, page]);

  async function requestCode(event?: React.FormEvent, again = false) {
    event?.preventDefault();
    setMessage("");
    const response = await fetch("/auth/request-code", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    });
    if (!response.ok) {
      setMessage("Unable to request a code. Please retry.");
      return;
    }
    setSent(true);
    setMessage(
      again
        ? `We sent a new six-digit code to ${email}.`
        : `We sent a six-digit code to ${email}.`
    );
  }

  /** Back to the email step with the code cleared. */
  function useDifferentEmail() {
    setSent(false);
    setCode("");
    setMessage("");
  }

  async function verifyCode(event: React.FormEvent) {
    event.preventDefault();
    setMessage("");
    const response = await fetch("/auth/verify-code", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code }),
    });
    if (!response.ok) {
      setMessage("Invalid or expired code. Request a new code.");
      return;
    }
    const destination = safeDestination();
    if (isOtherDocument(new URL(destination, location.origin).pathname)) {
      location.replace(destination);
      return;
    }
    navigate(destination, { replace: true });
    await refresh();
  }

  async function signOut(): Promise<boolean> {
    try {
      const response = await fetch("/auth/sign-out", {
        method: "POST",
        credentials: "same-origin",
      });
      if (!response.ok) return false;
    } catch {
      return false;
    }
    // Borrow Request drafts (#252) are the account's: none stay in this tab for whoever signs in next.
    transitionAccount(null);
    setSession({ signedIn: false, userId: null });
    setOwnerCatalog(null);
    // An unsent proposal is lost with the session: sign-out never asks.
    navigate(DEFAULT_PATH, { replace: true, force: true });
    return true;
  }

  // The signed-out screens (#163). A public page whose session read failed is shown signed out: it never
  // needed the session before #163.
  const go = (to: string) => navigate(to);
  if (session === null && !(isPublic && message))
    return <LoadingScreen message={message} />;
  if (!signedIn) {
    if (path === LANDING_PATH)
      return (
        <PublicLayout onNavigate={go}>
          <LandingPage onNavigate={go} />
        </PublicLayout>
      );
    if (publicPage)
      return (
        <PublicLayout
          current={publicPage.kind === "discover" ? "discover" : undefined}
          onNavigate={go}
        >
          <PageFrame resetKey={path}>
            <PublicPageView
              page={publicPage}
              signedIn={false}
              onNavigate={go}
            />
          </PageFrame>
        </PublicLayout>
      );
    if (
      !def &&
      friendHandle === null &&
      friendTradeHandle === null &&
      path !== SIGN_IN_PATH
    )
      return (
        <PublicLayout onNavigate={go}>
          <DeadEnd kind="not-found" signedIn={false} onNavigate={go} />
        </PublicLayout>
      );
    // At /sign-in, or in place of the protected page asked for, which signing in then opens.
    return (
      <PublicLayout current="sign-in" onNavigate={go}>
        <SignInScreen
          continuing={safeDestination() !== DEFAULT_PATH}
          visiting={visitedPage()}
          status={message}
          onNavigate={go}
          emailForms={
            <EmailCodeForms
              email={email}
              code={code}
              sent={sent}
              onEmail={setEmail}
              onCode={setCode}
              onRequestCode={requestCode}
              onVerifyCode={verifyCode}
              onUseDifferentEmail={useDifferentEmail}
              onResend={() => void requestCode(undefined, true)}
            />
          }
        />
      </PublicLayout>
    );
  }

  const userId = session?.userId ?? "";
  const accountEmail = session?.email ?? null;
  function renderPage(id: PageId, active: boolean) {
    return (
      <PageFrame resetKey={active ? path : id}>
        {pageContent(id, active)}
      </PageFrame>
    );
  }
  function pageContent(id: PageId, active: boolean) {
    const pagePath = pageAddress(id, active, path);
    switch (id) {
      case "collection":
        // Collection Import (#226) shows in Collection's place; saving lands on its Storage Leaf in a new Workspace.
        if (pagePath === COLLECTION_IMPORT_PATH)
          return (
            <CollectionImportPage
              onCancel={() => navigate(pageDef("collection").path)}
              onLanded={(id) => navigate(workspaceHref(id), { replace: true })}
            />
          );
        return (
          <Workspace
            key={userId}
            userId={userId}
            address={address}
            onNavigate={navigate}
            onCloseCard={closeOverlay}
            active={active}
            onImport={() => navigate(COLLECTION_IMPORT_PATH)}
            onOpenDeck={(id) =>
              navigate(`${pageDef("decks").path}/${encodeURIComponent(id)}`)
            }
            onOpenLoan={(id) => navigate(loanPath(id))}
          />
        );
      case "decks": {
        // /decks is the index (My Decks) and /decks/want-list the Want List (#209), one page with a switch between
        // them; /decks/import imports a list (#212); /decks/<id> opens that Deck in the deck builder (#176), and
        // /decks/<id>/replace its Replace list… (#215); /decks/new opens the deck builder on a new Deck (#874).
        const deckId = sectionAt(pagePath);
        if (deckId === "import")
          return (
            <ImportPage
              onOpenDeck={(id) =>
                navigate(`${pageDef("decks").path}/${encodeURIComponent(id)}`)
              }
              onAllDecks={() => navigate(pageDef("decks").path)}
            />
          );
        const replacing = replacedDeckAt(deckId);
        if (replacing)
          return (
            <ReplaceListPage
              key={replacing}
              deckId={replacing}
              onOpenDeck={(id) =>
                navigate(`${pageDef("decks").path}/${encodeURIComponent(id)}`)
              }
              onAllDecks={() => navigate(pageDef("decks").path)}
            />
          );
        const isNew = deckId === NEW_DECK_SEGMENT;
        return deckId && deckId !== WANT_LIST_SEGMENT ? (
          <DeckBuilderPage
            key={
              isNew || deckId === newDeckId.current ? NEW_DECK_SEGMENT : deckId
            }
            deckId={isNew ? null : deckId}
            onCreated={(id) => {
              newDeckId.current = id;
              navigate(`${pageDef("decks").path}/${encodeURIComponent(id)}`, {
                replace: true,
                preserveScroll: true,
              });
            }}
            address={address}
            onNavigate={navigate}
            onCloseCard={closeOverlay}
            onAllDecks={() => navigate(pageDef("decks").path)}
            onReplaceList={() => navigate(replacePath(deckId))}
            onWantList={() => navigate(wantListPath(deckId))}
          />
        ) : (
          <DecksPage
            active={active}
            view={deckId === WANT_LIST_SEGMENT ? "want-list" : "decks"}
            onOpenDeck={(id) =>
              navigate(`${pageDef("decks").path}/${encodeURIComponent(id)}`)
            }
            onNavigate={navigate}
            message={message}
          />
        );
      }
      case "catalog":
        return (
          <CatalogPage
            key={userId}
            active={active}
            message={message}
            address={address}
            onNavigate={navigate}
            onCloseCard={closeOverlay}
          />
        );
      case "loans":
        // /loans lists the Loans; /loans/<id> is one Loan (#252).
        return (
          <LoansPage
            active={active}
            loanId={sectionAt(pagePath)}
            onOpenLoan={(id, options) => navigate(loanPath(id), options)}
            onAllLoans={() => navigate(pageDef("loans").path)}
            onOpenDeck={(id) =>
              navigate(`${pageDef("decks").path}/${encodeURIComponent(id)}`)
            }
          />
        );
      case "trades":
        // /trades is the Trades list, /trades/list My Trade List (Trading #269), /trades/new/<Handle> the proposal
        // builder for that Friend (#284) and /trades/<id> one Trade (#270).
        return (
          <TradesPage
            active={active}
            section={sectionAt(pagePath)}
            onNavigate={navigate}
          />
        );
      case "reports":
        return <MissingCardsPage active={active} message={message} />;
      case "owner":
        return (
          <OwnerControlsPage
            active={active}
            status={ownerCatalog}
            section={ownerSection(sectionAt(pagePath))}
            onSection={(next) => navigate(ownerSectionPath(next))}
            onStatus={setOwnerCatalog}
            message={message}
            onMessage={(next) => {
              if (ownerShown.current) setMessage(next);
            }}
          />
        );
      case "settings":
        return <SettingsPage active={active} email={accountEmail} />;
    }
  }
  const tabAddress = (id: PageId) =>
    id === "collection"
      ? withoutListOverlays(collectionAddress.current)
      : id === "catalog"
        ? catalogAddress.current
        : pageDef(id).path;

  return (
    <OpenProposalProvider onNavigate={go}>
      <Shell
        path={path}
        page={page}
        email={accountEmail}
        name={session?.name ?? null}
        image={avatarImage(session?.image)}
        owner={ownerCatalog !== null}
        userId={userId}
        onOpenLoan={(id) => {
          if (loanPath(id) !== path) navigate(loanPath(id));
        }}
        onOpenTrade={(id) => {
          if (tradePath(id) !== path) navigate(tradePath(id));
        }}
        hrefFor={tabAddress}
        onNavigate={(next) => {
          if (pageDef(next).path !== path) navigate(tabAddress(next));
        }}
        onOpenFriend={(handle) => {
          if (friendCollectionPath(handle) !== path)
            navigate(friendCollectionPath(handle));
        }}
        onSignOut={signOut}
        scrollFor={scrollFor}
        focusFor={focusFor}
        entry={entry}
        renderPage={renderPage}
        other={
          publicPage
            ? {
                key: path,
                label: publicPageLabel(publicPage),
                content: (
                  <PageFrame resetKey={path}>
                    <PublicPageView
                      page={publicPage}
                      signedIn
                      onNavigate={go}
                    />
                  </PageFrame>
                ),
              }
            : friendHandle !== null
              ? {
                  key: path,
                  label: "Friend's Collection",
                  content: (
                    <PageFrame resetKey={path}>
                      <FriendCollectionPage
                        key={friendHandle}
                        handle={friendHandle}
                        onNavigate={go}
                      />
                    </PageFrame>
                  ),
                }
              : friendTradeHandle !== null
                ? {
                    key: path,
                    label: "Friend's Trade List",
                    content: (
                      <PageFrame resetKey={path}>
                        <FriendTradeListPage
                          key={friendTradeHandle}
                          handle={friendTradeHandle}
                          onNavigate={go}
                        />
                      </PageFrame>
                    ),
                  }
                : notFound
                  ? {
                      key: path,
                      label: "This page doesn't exist",
                      content: (
                        <PageFrame resetKey={path}>
                          <DeadEnd kind="not-found" signedIn onNavigate={go} />
                        </PageFrame>
                      ),
                    }
                  : null
        }
      />
    </OpenProposalProvider>
  );
}

// Old addresses (/workspace and /locations for Collection, /settings/sign-ins for Settings) are rewritten before
// anything renders, keeping the query, so /workspace?location=<id> still opens that Location and a sign-in link
// failure returned to /settings/sign-ins still reaches the Sign-ins section. An address that differs from a route
// only by one trailing slash (/collection/, /discover/, /friends/<handle>/) is that route.
// Keep / for signed-out visitors; the signed-in route effect opens Collection.
const loadedPath = appPath(location.pathname);
// A Connect returns to /settings/sign-ins, so Sign-ins is opened once. A failed one (?error) opens it itself, with the
// focus on its message.
if (
  /^\/settings\/sign-ins\/?$/.test(location.pathname) &&
  !new URLSearchParams(location.search).has("error")
)
  askForSettingsSectionAtLoad("sign-ins");
if (location.pathname !== LANDING_PATH && loadedPath !== location.pathname)
  history.replaceState(
    null,
    "",
    `${loadedPath}${location.search}${location.hash}`
  );

// Starts the first page's code alongside the session read. The bare origin is Collection once signed in.
preloadInitialPage(loadedPath);

createRoot(document.getElementById("root")!).render(
  <>
    <App />
    <DocumentScrollbar />
  </>
);
