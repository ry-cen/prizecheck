import { useEffect, useRef, useState } from "react";
import { BlockedSection } from "../../settings/BlockedSection";
import {
  SettingsFoldContext,
  type SettingsSectionId,
} from "../../settings/FoldedSection";
import { PrivacySection } from "../../settings/PrivacySection";
import { useSettingsFold } from "../../settings/useSettingsFold";
import {
  WantListCountingSection,
  type WantListCountingPort,
} from "../../settings/WantListCountingSection";
import { PageHeader } from "../../shell/PageHeader";
import { SignInsSection } from "../../shell/SignInsSection";
import { BLOCKED_NOBODY } from "../../social/blockMessages";
import type { View } from "./navigation";

type Props = {
  /** Whether Settings is the page on screen. */
  shown: boolean;
  settings: WantListCountingPort;
  email: string | null;
  section?: View["settings"];
  /** Raised when a link asks for `section` again at the address already shown. */
  asks: number;
};

const PRIVACY: ReadonlySet<SettingsSectionId> = new Set(["privacy"]);

/**
 * Riftbound's Settings page (#944), opened from the account menu with every section folded, as Pokémon's is. The Want
 * List's "Change it in Settings", a return from Connect and other links name a `section`: it starts open, with the
 * focus on its heading. Privacy (#1093) is the collector's one identity in both games, so it reads and changes the
 * record Pokémon's page does.
 *
 * Leaving the page unmounts it, so each visit reads again, unless Privacy has unsaved fields or a save under way: then
 * it is kept, hidden, until they are saved or put back, and only leaving the document warns.
 */
export function SettingsPage(props: Props) {
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  if (!props.shown && !unsaved) return null;
  return <Sections {...props} unsaved={unsaved} onUnsaved={setUnsaved} />;
}

function Sections({
  shown,
  settings,
  email,
  section,
  asks,
  unsaved,
  onUnsaved,
}: Props & { unsaved: boolean; onUnsaved: (unsaved: boolean) => void }) {
  // Blocked Collectors is part of Privacy.
  const folded = section === "blocked" ? "privacy" : section;
  const fold = useSettingsFold({
    unsaved: unsaved ? PRIVACY : undefined,
    first: folded,
  });
  // Another Settings address, another ask for this one, or a return to a kept page, opens the page anew. During this
  // render, so the section is already open when its heading takes the focus.
  const address = shown ? `${section ?? ""} ${asks}` : null;
  const [opened, setOpened] = useState(address);
  if (address !== opened) {
    setOpened(address);
    if (shown) fold.reveal(folded);
  }
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!shown) return;
    const target = section
      ? document.getElementById(section)?.querySelector<HTMLElement>("h2, h3")
      : heading.current;
    target?.focus();
  }, [shown, section, asks]);
  return (
    <SettingsFoldContext.Provider value={fold}>
      <main
        data-settings-content
        hidden={!shown}
        className="mx-auto box-border flex max-w-7xl flex-col gap-4 px-7 py-7 phone:px-4 phone:py-5 [&>*]:max-w-3xl"
      >
        <PageHeader title="Settings" headingRef={heading} />
        <WantListCountingSection settings={settings} />
        <PrivacySection
          active={shown}
          onDirtyChange={onUnsaved}
          blocked={<BlockedSection active={shown} empty={BLOCKED_NOBODY} />}
        />
        <SignInsSection game="riftbound" active={shown} email={email} />
      </main>
    </SettingsFoldContext.Provider>
  );
}
