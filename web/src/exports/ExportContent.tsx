import type { ReactNode } from "react";
import { OLD_BUTTONS, OLD_FIELDS, OLD_TEXT } from "../ui/legacyContent";

// The export panels' plain elements (MassEntryPanel, ExportOutput, Pokémon's Live export), styled from here so every
// export dialog, the deck builder's, the Want List's and the Published Deck page's (#183), shows them alike.
const EXPORT_CONTENT = `${OLD_BUTTONS} ${OLD_FIELDS} ${OLD_TEXT} [&_section]:flex [&_section]:min-w-0 [&_section]:flex-col [&_section]:items-stretch [&_section]:gap-3 [&_section>button]:self-start [&_section>a]:self-start [&_h3]:text-body [&_h3]:font-semibold [&_p]:text-meta [&_p]:text-text-muted [&_li]:text-meta [&_li]:text-text-muted [&_ul]:m-0 [&_ul]:list-disc [&_ul]:pl-5 [&_pre]:m-0 [&_pre]:box-border [&_pre]:block [&_pre]:max-h-[40dvh] [&_pre]:w-full [&_pre]:overflow-auto [&_pre]:rounded-control [&_pre]:border [&_pre]:border-solid [&_pre]:border-border [&_pre]:bg-bg [&_pre]:p-3 [&_pre]:text-meta [&_pre]:whitespace-pre-wrap [&_pre]:text-text [&_pre]:tabular-nums [&_pre]:wrap-anywhere [&_textarea]:m-0 [&_textarea]:box-border [&_textarea]:block [&_textarea]:max-h-[40dvh] [&_textarea]:w-full [&_textarea]:resize-y [&_textarea]:overflow-auto [&_textarea]:rounded-control [&_textarea]:border [&_textarea]:border-solid [&_textarea]:border-border [&_textarea]:bg-bg [&_textarea]:p-3 [&_textarea]:text-meta [&_textarea]:whitespace-pre-wrap [&_textarea]:text-text [&_textarea]:tabular-nums [&_textarea]:wrap-anywhere [&_[role=dialog]]:mt-3 [&_[role=dialog]]:box-border [&_[role=dialog]]:flex [&_[role=dialog]]:flex-wrap [&_[role=dialog]]:items-center [&_[role=dialog]]:gap-3 [&_[role=dialog]]:rounded-panel [&_[role=dialog]]:border [&_[role=dialog]]:border-solid [&_[role=dialog]]:border-accent-border [&_[role=dialog]]:bg-surface-raised [&_[role=dialog]]:p-4 [&_[role=dialog]_p]:basis-full phone:[&_a]:inline-flex phone:[&_a]:min-h-tap phone:[&_a]:items-center`;

/** The part of an export dialog that holds its panel. Escape inside the TCGplayer confirmation closes only that
 * confirmation, never the dialog. */
export function ExportContent({ children }: { children: ReactNode }) {
  return (
    <div
      className={EXPORT_CONTENT}
      onKeyDown={(event) => {
        // The confirmation's own handler closes it first; a cancelled keydown keeps the Dialog open.
        if (
          event.key === "Escape" &&
          event.target instanceof Element &&
          event.target.closest('div[role="dialog"]')
        )
          event.preventDefault();
      }}
    >
      {children}
    </div>
  );
}
