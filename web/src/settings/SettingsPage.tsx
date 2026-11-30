import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { FirstReadContext, useFirstReadSettled } from "../shell/keptRead";
import {
  SettingsNavigationScope,
  SETTINGS_LOADING_SECTIONS,
} from "./settingsNavigation";
import { PriceCredit } from "../ui/PriceCredit";
import { PageHeader } from "../shell/PageHeader";
import { SignInsSection } from "../shell/SignInsSection";
import { BlockedSection } from "./BlockedSection";
import { ForTradeLocationsSection } from "./ForTradeLocationsSection";
import { HiddenLocationsSection } from "./HiddenLocationsSection";
import { OpenDiscoverySection } from "./OpenDiscoverySection";
import { PrivacySection } from "./PrivacySection";
import { WantListCountingSection } from "./WantListCountingSection";
import { useReportSettingsUnsaved } from "./settingsUnsaved";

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
  const [privacyUnsaved, setPrivacyUnsaved] = useState<readonly string[]>([]);
  const [discoveryUnsaved, setDiscoveryUnsaved] = useState<readonly string[]>(
    []
  );
  // The shell says what is unsaved while this page is hidden (settingsUnsaved.ts).
  useReportSettingsUnsaved([...privacyUnsaved, ...discoveryUnsaved]);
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
        <main className="mx-auto box-border flex max-w-7xl flex-col gap-8 px-7 py-7 phone:px-4 phone:py-5 [&>*]:max-w-3xl">
          <PageHeader title="Settings" />
          <WantListCountingSection />
          <PrivacySection
            onDirtyChange={setPrivacyDirty}
            onUnsavedChange={setPrivacyUnsaved}
            blocked={<BlockedSection active={active} />}
          >
            <HiddenLocationsSection active={active} />
            <ForTradeLocationsSection active={active} />
          </PrivacySection>
          <OpenDiscoverySection
            onDirtyChange={setDiscoveryDirty}
            onUnsavedChange={setDiscoveryUnsaved}
          />
          <SignInsSection active={active} email={email} />
          <PriceCredit className="phone:pb-tabbar" />
        </main>
      </FirstReadContext.Provider>
    </SettingsNavigationScope.Provider>
  );
}
