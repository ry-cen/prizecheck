import { useRef, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { ChevronDown, X } from "lucide-react";
import { Icon } from "./Icon";

type Props = {
  /** Whether the filter is on (aria-pressed). */
  selected: boolean;
  onChange: (selected: boolean) => void;
  disabled?: boolean;
  children: ReactNode;
};

// The button is the 44 px phone tap area; the inner span is the drawn chip.
const OUTER =
  "group m-0 box-border inline-flex h-chip shrink-0 cursor-pointer items-center justify-center border-0 bg-transparent p-0 font-sans disabled:cursor-default disabled:opacity-45 phone:h-tap phone:min-w-tap";
const INNER =
  "box-border inline-flex h-chip items-center gap-1 whitespace-nowrap rounded-round border px-2.5 text-meta group-hover:border-control-outline phone:h-control";
const OFF = "border-border-strong text-text-muted";
const ON = "border-accent-border bg-accent-wash text-accent-strong";

/**
 * A toggleable filter chip (ADR 0012). It is drawn at 24 px on desktop and 30 px on a phone. On a phone
 * the button itself is a 44 px box around the drawn chip, so the whole tap area is the button and a
 * scroll container around a row of chips can't clip it (a pseudo-element extension would be clipped).
 */
export function Chip({ selected, onChange, disabled, children }: Props) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={() => onChange(!selected)}
      className={OUTER}
    >
      <span
        className={`${INNER} border-border-strong text-text-muted group-aria-pressed:border-accent-border group-aria-pressed:bg-accent-wash group-aria-pressed:text-accent-strong`}
      >
        {children}
      </span>
    </button>
  );
}

/**
 * A chip that opens a picker (Catalog's set picker, #173): drawn and sized like Chip, with a chevron. It is not a
 * toggle; it shows the selected look while a value is chosen (`active`) and says it opens a dialog.
 */
export function PickerChip({
  active,
  onClick,
  buttonRef,
  children,
}: {
  active: boolean;
  onClick: () => void;
  buttonRef?: Ref<HTMLButtonElement>;
  children: ReactNode;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      aria-haspopup="dialog"
      onClick={onClick}
      className={OUTER}
    >
      <span className={`${INNER} ${active ? ON : OFF}`}>
        {children}
        <Icon icon={ChevronDown} size={14} />
      </span>
    </button>
  );
}

/**
 * A filter that is on, shown as a selected chip with an ×: pressing it turns the filter off. Its name says so
 * ("Remove filter: Owned"), since the × alone says nothing to a screen reader.
 */
export function RemoveChip({
  onRemove,
  children,
}: {
  onRemove: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-label={`Remove filter: ${children}`}
      onClick={onRemove}
      className={OUTER}
    >
      <span className={`${INNER} ${ON} pr-1.5`}>
        {children}
        <Icon icon={X} size={14} />
      </span>
    </button>
  );
}

/**
 * A row of chips with exactly one chosen, read as a radio group (#876): Owned / All, or a format with Any. It wraps
 * instead of scrolling. As in any radio group, Tab reaches the chosen chip and the arrow keys, Home and End move
 * the choice. Drawn like Chip, with the chosen chip in the selected look.
 */
export function RadioChips({
  labelledBy,
  options,
  value,
  onChange,
}: {
  /** The id of the element that names the group. */
  labelledBy: string;
  options: readonly ChoiceOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const chosen = Math.max(
    0,
    options.findIndex((option) => option.value === value)
  );
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const radios = Array.from(
      row.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []
    );
    const index = radios.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const next =
      event.key === "ArrowRight" || event.key === "ArrowDown"
        ? (index + 1) % radios.length
        : event.key === "ArrowLeft" || event.key === "ArrowUp"
          ? (index - 1 + radios.length) % radios.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? radios.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    radios[next].focus();
    if (options[next].value !== value) onChange(options[next].value);
  }
  return (
    <div
      ref={row}
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={onKeyDown}
      className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 phone:gap-y-0"
    >
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          tabIndex={index === chosen ? 0 : -1}
          onClick={() => {
            if (option.value !== value) onChange(option.value);
          }}
          className={OUTER}
        >
          <span
            className={`${INNER} ${OFF} group-aria-checked:border-accent-border group-aria-checked:bg-accent-wash group-aria-checked:text-accent-strong`}
          >
            {option.label}
          </span>
        </button>
      ))}
    </div>
  );
}

export type ChoiceOption = { value: string; label: string };

/**
 * A single-choice row of chips (the Scan Tray's finishes, #318), built on Chip's look: exactly one option is
 * selected, or none while `value` is null (a row that needs its finish picked again). A tap on the selected chip
 * does nothing. The group is named by `label`; each chip is a pressed or not-pressed button.
 */
export function ChoiceChips({
  label,
  options,
  value,
  onChange,
  disabled,
}: {
  label: string;
  options: readonly ChoiceOption[];
  value: string | null;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-x-1">
      {options.map((option) => (
        <Chip
          key={option.value}
          selected={option.value === value}
          disabled={disabled}
          onChange={() => {
            if (option.value !== value) onChange(option.value);
          }}
        >
          {option.label}
        </Chip>
      ))}
    </div>
  );
}
