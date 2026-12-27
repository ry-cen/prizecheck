import { ChevronDown } from "lucide-react";
import {
  createContext,
  useContext,
  useId,
  type ReactNode,
  type Ref,
} from "react";

const SECTION_IDS = ["decks", "privacy", "open-discovery", "sign-ins"] as const;

export type SettingsSectionId = (typeof SECTION_IDS)[number];

export function isSettingsSection(id: string | null): id is SettingsSectionId {
  return SECTION_IDS.some((section) => section === id);
}

export type SettingsFold = {
  open: ReadonlySet<SettingsSectionId>;
  toggle: (section: SettingsSectionId) => void;
  /** Opens a section, for something that has to be seen in it; without one, folds every section it can. */
  reveal: (section?: SettingsSectionId) => void;
};

/** The Settings page's open sections. Without a provider (a section on its own), every section is open. */
export const SettingsFoldContext = createContext<SettingsFold | null>(null);

/**
 * A Settings section folded to its title and a one-line summary of the current choice (#900). The title row, summary
 * included, opens and closes it. The body stays mounted while closed, so drafts, requests and loaded data survive.
 */
export function FoldedSection({
  section,
  title,
  summary,
  headingRef,
  children,
}: {
  section: SettingsSectionId;
  title: string;
  /** Sentence case, and safe while loading or after a failed read. */
  summary: string;
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}) {
  const fold = useContext(SettingsFoldContext);
  const open = fold ? fold.open.has(section) : true;
  const base = useId();
  const titleId = `${base}-title`;
  const panelId = `${base}-panel`;
  const summaryId = `${base}-summary`;
  return (
    <section
      // What a "show me that section" request scrolls to.
      id={section}
      aria-labelledby={titleId}
      className="flex flex-col border-b border-border pb-3"
    >
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="m-0 text-heading font-semibold"
      >
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-labelledby={titleId}
          aria-describedby={summaryId}
          onClick={() => fold?.toggle(section)}
          className="flex min-h-control w-full cursor-pointer items-center justify-between gap-3 border-0 bg-transparent p-0 text-left text-text phone:min-h-tap"
        >
          <span className="flex min-w-0 flex-col">
            <span id={titleId}>{title}</span>
            <span
              id={summaryId}
              className="text-meta font-normal wrap-anywhere text-text-muted"
            >
              {summary}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={`size-4 shrink-0 text-text-muted ${open ? "rotate-180" : ""}`}
          />
        </button>
      </h2>
      <div id={panelId} hidden={!open}>
        <div className="flex flex-col gap-3 pt-3">{children}</div>
      </div>
    </section>
  );
}
