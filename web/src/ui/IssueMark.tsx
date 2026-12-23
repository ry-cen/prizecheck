/** The "!" mark on a line with a card-level format issue: the mark, not the colour, says it. */
export function IssueMark() {
  return (
    <span
      aria-hidden="true"
      className="absolute -left-1.5 -top-1.5 z-1 box-border flex h-4 w-4 items-center justify-center rounded-round border border-border-strong bg-surface text-caption font-bold leading-none text-text-muted"
    >
      !
    </span>
  );
}
