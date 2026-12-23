import { useEffect, useRef } from "react";
import {
  SettingsFoldContext,
  type SettingsSectionId,
} from "../../settings/FoldedSection";
import { useSettingsFold } from "../../settings/useSettingsFold";
import {
  WantListCountingSection,
  type WantListCountingPort,
} from "../../settings/WantListCountingSection";
import { PageHeader } from "../../shell/PageHeader";
import { SignInsSection } from "../../shell/SignInsSection";

/**
 * Riftbound's Settings page (#944), opened from the account menu with every section folded, as Pokémon's is. The Want
 * List's "Change it in Settings" and a return from Connect name a `section`: it starts open, with the focus on its
 * heading.
 */
export function SettingsPage({
  settings,
  email,
  section,
}: {
  settings: WantListCountingPort;
  email: string | null;
  section?: SettingsSectionId;
}) {
  const fold = useSettingsFold({ first: section });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const target = section
      ? document.getElementById(section)?.querySelector("h2")
      : heading.current;
    target?.focus();
  }, []);
  return (
    <SettingsFoldContext.Provider value={fold}>
      <main
        data-settings-content
        className="mx-auto box-border flex max-w-7xl flex-col gap-4 px-7 py-7 phone:px-4 phone:py-5 [&>*]:max-w-3xl"
      >
        <PageHeader title="Settings" headingRef={heading} />
        <WantListCountingSection settings={settings} />
        {/* The page is mounted only while it is shown. */}
        <SignInsSection game="riftbound" active email={email} />
      </main>
    </SettingsFoldContext.Provider>
  );
}
