import { isPlainClick } from "./appLink";
import { AddQueueAccount } from "../catalog/useStoredAddQueue";
import { restorePageFocus, type PageFocus } from "./restorePageFocus";
import { restorePageScroll } from "./restorePageScroll";
import { usePageTitle } from "./usePageTitle";
import { LoanRecoveryProvider } from "../loans/LoanRecovery";
import { itemTabName } from "../threads/threadPresentation";
import { PageVisibility } from "../ui/PageVisibility";
import { mountedPages } from "./keptPages";
import { preloadShellPages } from "./lazyPages";
import { FirstReadContext } from "./keptRead";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type CSSProperties,
} from "react";
import {
  ArrowLeftRight,
  BookOpen,
  Flag,
  Handshake,
  Layers,
  LayoutGrid,
  LogOut,
  Settings,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import { BorrowDraftsProvider } from "../loans/BorrowDrafts";
import { Icon } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { takeLandingToast } from "../scanner/ui/landing";
import { ToastProvider, useToast, useToastClearance } from "../ui/Toast";
import { FriendsButton, FriendsProvider } from "../social/FriendsDrawer";
import {
  Badge,
  InboxButton,
  InboxProvider,
  useThreadCounts,
} from "../inbox/Inbox";
import {
  SettingsNavigationScope,
  useSettingsNavigation,
} from "../settings/settingsNavigation";
import {
  SettingsUnsavedScope,
  unsavedFieldKey,
  unsavedNotice,
} from "../settings/settingsUnsaved";
import { AccountSheetProvider, Avatar } from "./AccountSheet";
import { SettingsUnsavedCue } from "./SettingsUnsavedCue";
import { PhoneHeaderActions } from "./HeaderActions";
import { PageStandInContext, type PageStandIn } from "./PageFrame";
import {
  ACCOUNT_PAGES,
  DESKTOP_TABS,
  PHONE_TABS,
  pageDef,
  type PageId,
} from "./routes";

const ICONS: Record<PageId, LucideIcon> = {
  collection: LayoutGrid,
  decks: Layers,
  catalog: BookOpen,
  loans: ArrowLeftRight,
  trades: Handshake,
  reports: Flag,
  settings: Settings,
  owner: ShieldCheck,
};

type Props = {
  /** The page to show; unknown addresses use the not-found other slot. */
  page: PageId;
  path: string;
  entry: string;
  /** The signed-in email, when the session gave one. */
  email: string | null;
  /** The name from the latest provider sign-in, shown above the email in the avatar menu. */
  name?: string | null;
  /** The provider picture (an https URL on a configured provider's image host, checked by the gateway). */
  image?: string | null;
  owner: boolean;
  /** The signed-in account id: Borrow Request drafts (#252) are kept per account. */
  userId: string;
  hrefFor: (page: PageId) => string;
  onNavigate: (page: PageId) => void;
  /** Opens one Loan (/loans/<id>, #252), from the toast after a Borrow Request is sent and from the inbox (#259). */
  onOpenLoan: (id: string) => void;
  /** Opens one Trade (/trades/<id>), from the inbox (Trading #273). */
  onOpenTrade: (id: string) => void;
  /** Opens a Friend's Collection (#250) from the Friends drawer, by their Handle. */
  onOpenFriend: (handle: string) => void;
  /** Resolves false when sign-out failed; the shell then says so in a toast. */
  onSignOut: () => Promise<boolean>;
  /** The scroll position the page at a path had when it was last left (useRoute). */
  scrollFor: (path: string) => number;
  /** Forward entry heading intent, or the control saved for a history traversal. */
  focusFor?: () => PageFocus | null;
  /** Renders a page; `active` is false while a kept-mounted page is hidden. */
  renderPage: (page: PageId, active: boolean) => ReactNode;
  /** A page that isn't one of the app's pages: Discover or a Published Deck, signed in (#163), or a Friend's
   * Collection (#250). While it is set the shell shows it instead of `page`, with no tab current; kept-mounted pages
   * stay mounted, hidden. `key` changes when it is another such page. */
  other?: { key: string; label: string; content: ReactNode } | null;
};

/**
 * The persistent app shell (#162): desktop header with tabs, the inbox's bell (#259), the Friends button (#247) and the
 * avatar menu, the phone header with the bell, the Friends button and the account avatar (#246), the bottom tab bar
 * (Loans in the old More slot, #252, with the inbox's count of Loans waiting on the collector, and Trades with its count
 * of Trades waiting on them, Trading #273), the Borrow Request
 * drafts tray (#252) and the page area. Switching pages swaps only the page area. A kept-mounted
 * page stays in the document, hidden, after its first visit, and is shown again with its scroll position;
 * all tab roots also mount in the background after sign-in. Detail screens unmount when left. A reload starts fresh.
 */
export function Shell(props: Props) {
  return (
    <ToastProvider>
      <InboxProvider
        onOpenLoan={props.onOpenLoan}
        onOpenTrade={props.onOpenTrade}
      >
        <FriendsProvider
          onPrivacy={() => props.onNavigate("settings")}
          onOpenCollection={props.onOpenFriend}
        >
          <LoanRecoveryProvider
            accountId={props.userId}
            accountName={props.name ?? props.email ?? null}
          >
            <BorrowDraftsProvider
              userId={props.userId}
              onOpenLoan={props.onOpenLoan}
            >
              <AddQueueAccount.Provider value={props.userId}>
                <ShellFrame {...props} />
              </AddQueueAccount.Provider>
            </BorrowDraftsProvider>
          </LoanRecoveryProvider>
        </FriendsProvider>
      </InboxProvider>
    </ToastProvider>
  );
}

function ShellFrame({
  page,
  path,
  entry,
  email,
  name = null,
  image = null,
  owner,
  onNavigate,
  hrefFor,
  onSignOut,
  scrollFor,
  focusFor,
  renderPage,
  other = null,
}: Props) {
  const toast = useToast();
  const toastClearance = useToastClearance();
  // The page's overlay scroll bar (DocumentScrollbar) clears the sticky header and the phone tab bar while the shell is up.
  useLayoutEffect(() => {
    document.documentElement.dataset.appShell = "";
    return () => {
      delete document.documentElement.dataset.appShell;
    };
  }, []);
  const counts = useThreadCounts();
  const tabCount = (id: PageId) =>
    id === "loans"
      ? (counts.loans.needs_you ?? 0)
      : id === "trades"
        ? (counts.trades.needs_you ?? 0)
        : 0;
  const tabName = (id: PageId) => {
    const count =
      id === "loans" ? counts.loans : id === "trades" ? counts.trades : null;
    return count
      ? itemTabName(id === "loans" ? "Loans" : "Trades", count)
      : undefined;
  };
  // Pages shown so far; a kept-mounted one stays mounted from its first visit.
  const [visited, setVisited] = useState<ReadonlySet<PageId>>(
    () => new Set(other ? [] : [page])
  );
  if (!other && !visited.has(page)) setVisited(new Set([...visited, page]));
  const [warm, setWarm] = useState<ReadonlySet<PageId>>(() => new Set());
  const settled = useRef(new Set<PageId>());
  const waiters = useRef(new Map<PageId, () => void>());
  const firstRead = useCallback((id: PageId) => {
    settled.current.add(id);
    waiters.current.get(id)?.();
    waiters.current.delete(id);
  }, []);
  useEffect(
    () =>
      preloadShellPages(owner, (id) => {
        setWarm((previous) => new Set([...previous, id]));
        if (settled.current.has(id)) return Promise.resolve();
        return new Promise<void>((resolve) => waiters.current.set(id, resolve));
      }),
    [owner]
  );
  const containers = useRef(new Map<PageId, HTMLDivElement>());
  const otherContainer = useRef<HTMLDivElement>(null);
  const phoneNavigation = useRef<HTMLElement>(null);
  const restoredFocusEntry = useRef<string | null>(null);
  const current = pageDef(page);
  // The page whose tab is current: none while another page is shown.
  const showing = other ? null : page;
  const otherKey = other?.key ?? null;
  // Sign-ins in the account sheet opens Settings at its Sign-ins section (#246, #326).
  const settingsNavigation = useSettingsNavigation(showing === "settings");
  // Settings holds drafts while another page is shown; say which are unsaved in a strip under the header (not a toast),
  // announced once when it appears, and offer the way back. Never shown while Settings is on screen.
  const [unsavedFields, setUnsavedFields] = useState<readonly string[]>([]);
  const reportUnsaved = useCallback(
    (next: readonly string[]) =>
      setUnsavedFields((previous) =>
        previous.length === next.length &&
        previous.every((field, index) => field === next[index])
          ? previous
          : next
      ),
    []
  );
  const unsavedMessage = unsavedNotice(unsavedFields);
  const cueShown = showing !== "settings" && unsavedMessage !== null;
  const [cueHeight, setCueHeight] = useState(0);
  const [cueStatus, setCueStatus] = useState("");
  const cueWasShown = useRef(false);
  useEffect(() => {
    // Said when the cue appears; a shorter list while it is up (a save landing elsewhere) updates the strip only.
    if (!cueShown) setCueStatus("");
    else if (!cueWasShown.current) setCueStatus(unsavedMessage ?? "");
    cueWasShown.current = cueShown;
  }, [cueShown, unsavedMessage]);
  // "Back to Settings" puts focus on the first field still unsaved once Settings is shown; any other navigation, or an
  // entry that doesn't land on Settings, drops the intent (a guard that refuses the return leaves it for the next one).
  const returnFocus = useRef(false);
  // Browser Back and Forward are never the cue's own return (that goes through navigate, which pushes), so a refused
  // return can't turn a later traversal onto Settings into a jump to a field.
  useEffect(() => {
    const drop = () => {
      returnFocus.current = false;
    };
    window.addEventListener("popstate", drop);
    return () => window.removeEventListener("popstate", drop);
  }, []);
  const unsavedNow = useRef(unsavedFields);
  unsavedNow.current = unsavedFields;
  // What Collection's page area shows instead of Collection (PageFrame): its code loading late, or failed to load.
  const [collectionStandIns, setCollectionStandIns] = useState<
    ReadonlySet<PageStandIn>
  >(() => new Set());
  const reportCollectionStandIn = useCallback(
    (standIn: PageStandIn, shown: boolean) => {
      setCollectionStandIns((current) => {
        if (current.has(standIn) === shown) return current;
        const next = new Set(current);
        if (shown) next.add(standIn);
        else next.delete(standIn);
        return next;
      });
    },
    []
  );

  // A confirmed Scan Tray leaves its toast for the page it lands on (the scanner is its own page, #318).
  useEffect(() => {
    const landed = takeLandingToast();
    if (landed) toast.show({ message: landed });
  }, [toast]);

  // The shell restores scroll positions itself; the browser's own restoration would fight it.
  useEffect(() => {
    const previous = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => {
      window.history.scrollRestoration = previous;
    };
  }, []);

  // Before paint: a kept-mounted page shown again returns to where it was; any other page starts at the top.
  useLayoutEffect(() => {
    // Browser Back or Forward can hide a kept-mounted page while one of its dialogs is open. Close them,
    // so no modal stays open (and no scroll lock stays on) over the page now shown, including a public
    // page shown through `other`. Their onClose keeps each owner's state in step.
    containers.current.forEach((container, id) => {
      if (id !== showing)
        container
          .querySelectorAll<HTMLDialogElement>("dialog[open]")
          .forEach((dialog) => dialog.close());
    });
    const container =
      otherKey !== null ? otherContainer.current : containers.current.get(page);
    const stopScroll = restorePageScroll(container, scrollFor(path));
    // Once per visit to an entry: a rerun for another reason must not bring back an old focus.
    const focus = focusFor?.();
    const stopFocus =
      restoredFocusEntry.current === entry && !(focus && "kind" in focus)
        ? () => {}
        : restorePageFocus(container, focus);
    restoredFocusEntry.current = entry;
    return () => {
      stopScroll();
      stopFocus();
    };
  }, [page, path, otherKey, entry]);

  // After the layout effect above (restorePageFocus), so the field wins over the heading it focused.
  useEffect(() => {
    if (!returnFocus.current) return;
    returnFocus.current = false;
    if (showing !== "settings") return;
    const container = containers.current.get("settings");
    if (!container) return;
    const keys = new Set(unsavedNow.current.map(unsavedFieldKey));
    const field = [
      ...container.querySelectorAll<HTMLElement>("[data-unsaved-field]"),
    ].find((input) => keys.has(input.dataset.unsavedField ?? null));
    const target = field ?? container.querySelector<HTMLElement>("h1");
    if (!target) return;
    if (!field && !target.hasAttribute("tabindex"))
      target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }, [showing, entry]);

  usePageTitle(
    () => (other ? otherContainer.current : containers.current.get(page)),
    other?.label || current.label,
    `${page}:${path}:${otherKey ?? ""}`,
    (heading) =>
      page === "collection" && heading === "All owned" ? current.label : heading
  );

  function go(next: PageId) {
    returnFocus.current = false;
    if (next !== "settings") settingsNavigation.cancel();
    // A page with item addresses (Decks: /decks/<id>) goes back to its own address when its tab is pressed
    // again; App ignores a press that would not change the address.
    if (next !== showing || pageDef(next).param) onNavigate(next);
  }
  async function signOut() {
    if (!(await onSignOut()))
      toast.show({
        message: "Couldn't sign out. Check your connection and try again.",
        sticky: true,
      });
  }
  function backToSettings() {
    go("settings");
    returnFocus.current = true;
  }
  // The skip link moves focus to the shown page's heading.
  function skipToContent(event: React.MouseEvent) {
    event.preventDefault();
    const heading = (
      other ? otherContainer.current : containers.current.get(page)
    )?.querySelector("h1");
    if (!heading) return;
    if (!heading.hasAttribute("tabindex"))
      heading.setAttribute("tabindex", "-1");
    heading.focus();
  }

  // The phone's second skip link moves focus to the first tab of the bottom bar, past the page's own controls.
  function skipToNavigation(event: React.MouseEvent) {
    event.preventDefault();
    phoneNavigation.current?.querySelector("a")?.focus();
  }

  const allowed = (id: PageId) => id !== "owner" || owner;
  const accountItems: MenuItem[] = [
    ...ACCOUNT_PAGES.filter(allowed).map((id) => ({
      label: pageDef(id).label,
      icon: ICONS[id],
      onSelect: () => go(id),
    })),
    { label: "Sign out", icon: LogOut, onSelect: () => void signOut() },
  ];
  const mounted = mountedPages(showing, visited, warm, owner);

  const shell = (
    <SettingsNavigationScope value={settingsNavigation.scope}>
      <AccountSheetProvider
        email={email}
        name={name}
        image={image}
        owner={owner}
        onSettings={() => {
          settingsNavigation.cancel();
          go("settings");
        }}
        onSignIns={() => {
          settingsNavigation.request("sign-ins");
          go("settings");
        }}
        onOwner={() => go("owner")}
        onReports={() => go("reports")}
        current={showing}
        onSignOut={() => void signOut()}
      >
        {/* Keep the final row scrollable above phone feedback, including wrapped toasts and lifted bars. */}
        <div
          data-app-shell=""
          style={
            {
              "--toast-clearance": `${toastClearance}px`,
              "--settings-cue-height": `${cueHeight}px`,
            } as CSSProperties
          }
          className={
            cueHeight > 0
              ? "min-h-dvh bg-bg font-sans text-text scheme-dark phone:pb-[calc(var(--layout-tabbar-height)+max(var(--target-touch),calc(var(--toast-clearance)+var(--space-2))))] [--layout-sticky-top:calc(var(--layout-header-height)_+_var(--settings-cue-height))] phone:[--layout-sticky-top:0px]"
              : "min-h-dvh bg-bg font-sans text-text scheme-dark phone:pb-[calc(var(--layout-tabbar-height)+max(var(--target-touch),calc(var(--toast-clearance)+var(--space-2))))]"
          }
        >
          {/* Said once, when the unsaved-changes strip appears; its own live region, apart from the toast host. */}
          <p
            role="status"
            aria-live="polite"
            data-testid="settings-unsaved-status"
            className="sr-only"
          >
            {cueStatus}
          </p>
          <a
            href="#main-content"
            onClick={skipToContent}
            className="fixed left-2 top-2 z-(--layer-modal) inline-flex min-h-tap -translate-y-[calc(100%+var(--space-4))] items-center rounded-control border border-control-outline bg-surface-raised px-3 text-body font-semibold text-text no-underline focus:translate-y-0"
          >
            Skip to main content
          </a>
          <a
            href="#main-views"
            onClick={skipToNavigation}
            className="fixed left-2 top-2 z-(--layer-modal) hidden min-h-tap -translate-y-[calc(100%+var(--space-4))] items-center rounded-control border border-control-outline bg-surface-raised px-3 text-body font-semibold text-text no-underline focus:translate-y-0 phone:inline-flex"
          >
            Skip to navigation
          </a>

          {/* Desktop header: sticky, so the tabs are in reach wherever the page is scrolled. At compact widths the gaps and
          the tabs' padding tighten so six tabs, two-digit Loans and Trades badges and the header actions fit down to 761 px
          (Trading #269 added Trades, #273 its badge). */}
          <header className="sticky top-0 z-(--layer-sticky) box-border flex h-header items-center gap-6 border-b border-border bg-bg px-7 compact:gap-3 compact:px-4 phone:hidden">
            <Wordmark />
            <nav
              aria-label="Main views"
              className="flex items-center gap-1 compact:gap-0.5"
            >
              {DESKTOP_TABS.map((id) => (
                <a
                  key={id}
                  href={hrefFor(id)}
                  aria-current={showing === id ? "page" : undefined}
                  aria-label={tabName(id)}
                  onClick={(event) => {
                    if (!isPlainClick(event)) return;
                    event.preventDefault();
                    go(id);
                  }}
                  className="no-underline inline-flex h-control cursor-pointer items-center gap-2 whitespace-nowrap rounded-control border-0 bg-transparent px-3 text-control font-medium text-text-muted hover:text-text compact:gap-1.5 compact:px-1.5 aria-[current=page]:bg-surface-selected aria-[current=page]:text-accent-strong"
                >
                  {pageDef(id).label}
                  {tabCount(id) > 0 && (
                    <span
                      aria-hidden="true"
                      className="box-border inline-block h-4.5 min-w-4.5 rounded-round bg-accent px-1 text-center text-micro leading-4.5 font-bold text-on-accent tabular-nums"
                    >
                      {tabCount(id)}
                    </span>
                  )}
                </a>
              ))}
            </nav>
            <div className="ml-auto flex items-center gap-2 compact:gap-1.5">
              <InboxButton />
              <FriendsButton />
              <Menu
                label="Account"
                triggerClassName="inline-flex size-8 cursor-pointer items-center justify-center rounded-round border border-accent-border bg-accent-fill p-0 text-control font-semibold text-accent-strong"
                trigger={<Avatar email={email} image={image} />}
                header={
                  (name || email) && (
                    <div className="m-0 border-b border-border px-3 pb-2 pt-1 text-meta">
                      {name && (
                        <p className="m-0 font-semibold text-text">{name}</p>
                      )}
                      {email && <p className="m-0 text-text-muted">{email}</p>}
                    </div>
                  )
                }
                items={accountItems}
              />
            </div>
          </header>

          {/* Phone header for pages that don't draw their own (Collection draws its own: ☰, title, Search,
          Filters & display and the same header actions, except while its page area shows a stand-in, its code loading
          past the placeholder delay or failed to load; then the shell draws this one so the wordmark, bell and account
          stay in reach): the wordmark, then the header actions (the account avatar,
          #246, and the bell, #259). The page's own heading sits right under it and the tab bar marks the section, so a title here would
          only repeat them. Where the wordmark and the actions can't share one row (a 320 px phone with text at 200%), the
          actions wrap onto a second row, still at the end, as the public header's links do; the header scrolls away on a
          phone. Collection supplies its own compact sticky header on taller phones. */}
          {(showing !== "collection" || collectionStandIns.size > 0) && (
            <header className="box-border hidden min-h-header flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-2 phone:flex">
              <Wordmark />
              <div className="ml-auto">
                <PhoneHeaderActions />
              </div>
            </header>
          )}

          {cueShown && unsavedMessage && (
            <SettingsUnsavedCue
              message={unsavedMessage}
              onBack={backToSettings}
              onHeight={setCueHeight}
            />
          )}

          {mounted.map((def) => (
            <div
              key={def.id}
              id={def.id === showing ? "main-content" : undefined}
              hidden={def.id !== showing}
              ref={(element) => {
                if (element) containers.current.set(def.id, element);
                else containers.current.delete(def.id);
              }}
            >
              <PageStandInContext.Provider
                value={def.id === "collection" ? reportCollectionStandIn : null}
              >
                <FirstReadContext.Provider value={() => firstRead(def.id)}>
                  <PageVisibility.Provider value={def.id === showing}>
                    {renderPage(def.id, def.id === showing)}
                  </PageVisibility.Provider>
                </FirstReadContext.Provider>
              </PageStandInContext.Provider>
            </div>
          ))}
          {other && (
            <div key={other.key} id="main-content" ref={otherContainer}>
              {other.content}
            </div>
          )}

          {/* Phone bottom tab bar. */}
          <nav
            ref={phoneNavigation}
            id="main-views"
            aria-label="Main views"
            className="fixed inset-x-0 bottom-0 z-(--layer-sticky) hidden h-tabbar border-t border-border bg-surface phone:flex"
          >
            {PHONE_TABS.map((id) => (
              <a
                key={id}
                href={hrefFor(id)}
                aria-current={showing === id ? "page" : undefined}
                aria-label={tabName(id)}
                onClick={(event) => {
                  if (!isPlainClick(event)) return;
                  event.preventDefault();
                  go(id);
                }}
                className={`${TAB_BAR_BUTTON} no-underline`}
              >
                <span className="relative inline-flex px-2">
                  <Icon icon={ICONS[id]} size={20} />
                  <Badge count={tabCount(id)} />
                </span>
                {pageDef(id).label}
              </a>
            ))}
          </nav>
        </div>
      </AccountSheetProvider>
    </SettingsNavigationScope>
  );
  return (
    <SettingsUnsavedScope value={reportUnsaved}>{shell}</SettingsUnsavedScope>
  );
}

const TAB_BAR_BUTTON =
  "flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0 text-caption font-medium text-text-muted aria-[current=page]:text-accent-strong";

/** The PrizeCheck wordmark, shared with the public header (#163). */
export function Wordmark() {
  return (
    <span className="whitespace-nowrap text-meta font-bold uppercase tracking-[2px]">
      <span aria-hidden="true" className="mr-2 text-accent">
        ✦
      </span>
      PrizeCheck
    </span>
  );
}
