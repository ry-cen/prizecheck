import type { RefObject } from "react";
import { ChevronDown } from "lucide-react";
import type { FormatCheck } from "../format_checks_generated";
import {
  FormatResultButton,
  RESULT_GROUP,
  RESULT_PART,
} from "../../../ui/FormatResultButton";
import { Icon } from "../../../ui/Icon";
import { Menu } from "../../../ui/Menu";
import { formatLabel, TARGET_FORMATS, type TargetFormat } from "./targetFormat";

type Props = {
  /** The Target Format shown: the Deck's, or the one a change in flight asks for. */
  value: TargetFormat;
  /** The Target Format's result as of today, or null while a change is in flight. */
  result: FormatCheck | null;
  /** A change is in flight: further choices are ignored until it settles. */
  busy: boolean;
  onChange: (format: TargetFormat) => void;
  onOpenResult: () => void;
  /** The result button, for focus return when the results dialog closes. */
  resultRef: RefObject<HTMLButtonElement | null>;
};

/**
 * The deck header's "Standard · ✓ Legal" control, with a chevron after the Format (#178): one rounded group holding the Target Format as a
 * kit menu button (owner decision 2026-10-14: a styled menu, not the native select) and the result as a button
 * that opens the results dialog. The menu lists the three Formats as menuitemradio items, the Deck's checked;
 * it opens on the checked one, and arrow keys, Home, End, Enter and Escape work as in every kit Menu. While a
 * change is in flight the menu still opens, but a choice is ignored until it settles. Both parts are 30 px tall
 * on desktop and 44 px on a phone, and so are the menu's items; on a narrow phone or with larger text the result wraps
 * under the Format inside the group rather than run off the screen. The result's status is said in words; its mark
 * and colour only repeat it.
 */
export function TargetFormatControl({
  value,
  result,
  busy,
  onChange,
  onOpenResult,
  resultRef,
}: Props) {
  const label = formatLabel(value);
  return (
    <div
      role="group"
      aria-label="Target Format and result"
      aria-busy={busy || undefined}
      className={RESULT_GROUP}
    >
      <Menu
        label={`Target Format: ${label}`}
        align="start"
        triggerClassName={`${RESULT_PART} inline-flex min-w-0 items-center gap-1 whitespace-nowrap rounded-l-round pl-3 pr-1 text-text hover:bg-surface-selected aria-expanded:bg-surface-selected`}
        trigger={
          <>
            {label}
            <Icon icon={ChevronDown} size={14} className="text-text-muted" />
          </>
        }
        items={TARGET_FORMATS.map((format) => ({
          label: format.label,
          checked: format.value === value,
          onSelect: () => {
            if (!busy && format.value !== value) onChange(format.value);
          },
        }))}
      />
      <FormatResultButton
        label={label}
        state={result ? { kind: "ready", result } : { kind: "checking" }}
        onOpen={onOpenResult}
        buttonRef={resultRef}
      />
    </div>
  );
}
