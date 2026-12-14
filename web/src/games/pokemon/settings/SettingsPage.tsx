import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { FirstReadContext, useFirstReadSettled } from "../../../shell/keptRead";
import {
  SettingsNavigationScope,
  SETTINGS_LOADING_SECTIONS,
  SettingsRequestedSection,
} from "../../../settings/settingsNavigation";
import {
  isSettingsSection,
  SettingsFoldContext,
  type SettingsSectionId,
} from "../../../settings/FoldedSection";
import { PriceCredit } from "./PriceCredit";
import { PageHeader } from "../../../shell/PageHeader";
import { SignInsSection } from "../../../shell/SignInsSection";
import { BlockedSection } from "../../../settings/BlockedSection";
import { ForTradeLocationsSection } from "./ForTradeLocationsSection";
import { HiddenLocationsSection } from "./HiddenLocationsSection";
import { OpenDiscoverySection } from "../../../settings/OpenDiscoverySection";
import { PrivacySection } from "../../../settings/PrivacySection";
import { WantListCountingSection } from "./WantListCountingSection";

/**
 * The Settings page (/settings, #207), opened from the desktop avatar menu and the phone account sheet. It replaced
 * the Sign-ins page, whose old address redirects here (routes.ts canonicalPath): a Decks section with the Want List
 * counting setting, a Privacy section with the collector's names and Invite Link (#246), an Open discovery section with
 * the switch and the collector's own zip code (Trading #297), then a Sign-ins section with
 * the Sign-ins page's content (the account sheet's Sign-ins opens it at #sign-ins).
 */
// A section here that loads data and so changes the page's height must report through useSettingsSectionSettled and
// be listed in SETTINGS_LOADING_SECTIONS (settingsNavigation.ts), or "open Sign-ins" can land before it has grown.
export function SettingsPage({
  email,
  active,
}: {
  email: string | null;
  active: boolean;
}) {
  const [privacyDirty, setPrivacyDirty] = useState(false);
  const [discoveryDirty, setDiscoveryDirty] = useState(false);
  // Kept pages retain drafts while hidden; only leaving the document loses them.
  const boundary = useRef(false);
  boundary.current = privacyDirty || discoveryDirty;
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!boundary.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  // Sections are folded (#900): one is open at a time, but one with unsaved fields stays open beside it.
  const unsaved = useRef(new Set<SettingsSectionId>());
  unsaved.current = new Set<SettingsSectionId>([
    ...(privacyDirty ? (["privacy"] as const) : []),
    ...(discoveryDirty ? (["open-discovery"] as const) : []),
  ]);
  const [open, setOpen] = useState<ReadonlySet<SettingsSectionId>>(
    () => new Set()
  );
  const reveal = useCallback(
    (section: SettingsSectionId) =>
      setOpen(
        (previous) =>
          new Set([
            ...[...previous].filter((other) => unsaved.current.has(other)),
            section,
          ])
      ),
    []
  );
  // Closing a section leaves any other open one as it is.
  const toggle = useCallback(
    (section: SettingsSectionId) =>
      setOpen((previous) => {
        if (!previous.has(section))
          return new Set([
            ...[...previous].filter((other) => unsaved.current.has(other)),
            section,
          ]);
        const next = new Set(previous);
        next.delete(section);
        return next;
      }),
    []
  );
  const fold = useMemo(
    () => ({ open, toggle, reveal }),
    [open, toggle, reveal]
  );
  // A requested section opens during this render, so it is already open when the shell scrolls to it.
  const requested = useContext(SettingsRequestedSection);
  const [seen, setSeen] = useState<string | null>(null);
  if (requested !== seen) {
    setSeen(requested);
    if (isSettingsSection(requested)) reveal(requested);
  }
  const forward = useContext(SettingsNavigationScope);
  const [settled, setSettled] = useState<ReadonlySet<string>>(() => new Set());
  const report = useCallback<NonNullable<typeof forward>>(
    (section, ready) => {
      forward?.(section, ready);
      setSettled((previous) => {
        if (previous.has(section) === ready) return previous;
        const next = new Set(previous);
        if (ready) next.add(section);
        else next.delete(section);
        return next;
      });
    },
    [forward]
  );
  const signInsSettled = useCallback(
    () =>
      setSettled((previous) =>
        previous.has("sign-ins") ? previous : new Set([...previous, "sign-ins"])
      ),
    []
  );
  useFirstReadSettled(
    [...SETTINGS_LOADING_SECTIONS, "sign-ins"].every((section) =>
      settled.has(section)
    )
  );
  return (
    <SettingsNavigationScope.Provider value={report}>
      <FirstReadContext.Provider value={signInsSettled}>
        <SettingsFoldContext.Provider value={fold}>
          <main className="mx-auto box-border flex max-w-7xl flex-col gap-4 px-7 py-7 phone:px-4 phone:py-5 [&>*]:max-w-3xl">
            <PageHeader title="Settings" />
            <WantListCountingSection />
            <PrivacySection
              onDirtyChange={setPrivacyDirty}
              blocked={<BlockedSection active={active} />}
            >
              <HiddenLocationsSection active={active} />
              <ForTradeLocationsSection active={active} />
            </PrivacySection>
            <OpenDiscoverySection onDirtyChange={setDiscoveryDirty} />
            <SignInsSection active={active} email={email} />
            <PriceCredit className="phone:pb-tabbar" />
          </main>
        </SettingsFoldContext.Provider>
      </FirstReadContext.Provider>
    </SettingsNavigationScope.Provider>
  );
}
