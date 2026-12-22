import type { CSSProperties } from "react";

/** The lowest and highest value a slider's handles can reach. */
export type Limits = { min: number; max: number };
/** The two ends chosen, in whole numbers; null leaves that end open. */
export type RangeValue = { min: number | null; max: number | null };

export const isOpen = (range: RangeValue) =>
  range.min === null && range.max === null;

// Each input is one thumb narrower than the slider, the low one to the left and the high one to the right, so two
// handles on one value sit side by side and each can still be grabbed, at either end too. Only the thumbs take the
// pointer, or the input on top would cover the other one's.
const INPUT =
  "absolute top-0 m-0 h-full w-[calc(100%-var(--thumb))] cursor-pointer appearance-none bg-transparent p-0 outline-none pointer-events-none slider-thumb:pointer-events-auto slider-thumb:size-(--thumb) slider-thumb:appearance-none slider-thumb:border-0 slider-thumb:bg-transparent [&::-moz-range-track]:bg-transparent";
const DOT =
  "pointer-events-none absolute top-1/2 box-border size-4 -translate-x-1/2 -translate-y-1/2 rounded-round border-2 border-accent bg-bg outline-offset-2 outline-focus phone:size-5";

/**
 * A slider with a low and a high handle, each the platform's own range input, so the keyboard, touch and screen readers
 * work as in any slider. A handle stops at the other one. At its limit a handle leaves its end open (null).
 */
export function RangeSlider({
  label,
  limits,
  value,
  onChange,
}: {
  /** What the values count ("Energy Cost"); the handles are named "Lowest …" and "Highest …" after it. */
  label: string;
  limits: Limits;
  value: RangeValue;
  onChange: (value: RangeValue) => void;
}) {
  const onScale = (end: number) =>
    Math.min(Math.max(end, limits.min), limits.max);
  const low = onScale(value.min ?? limits.min);
  const high = onScale(value.max ?? limits.max);
  const text = low === high ? low : `${low}–${high}`;
  if (limits.min === limits.max)
    return <p className="m-0 text-meta text-text tabular-nums">{text}</p>;
  const setLow = (next: number) => {
    if (next !== low)
      onChange({ ...value, min: next === limits.min ? null : next });
  };
  const setHigh = (next: number) => {
    if (next !== high)
      onChange({ ...value, max: next === limits.max ? null : next });
  };
  const shares = {
    "--low": (low - limits.min) / (limits.max - limits.min),
    "--high": (high - limits.min) / (limits.max - limits.min),
  } as CSSProperties;
  const scale = { type: "range", step: 1, ...limits } as const;
  return (
    <div className="flex max-w-80 items-center gap-3">
      <div
        style={shares}
        className="relative h-(--thumb) min-w-0 flex-1 [--thumb:var(--target-pointer)] [--travel:calc(100%-2*var(--thumb))] phone:[--thumb:var(--target-touch)]"
      >
        <span className="absolute inset-x-[calc(var(--thumb)/2)] top-1/2 box-border h-1 -translate-y-1/2 rounded-round bg-control-outline forced-colors:border" />
        <span className="absolute top-1/2 right-[calc(var(--thumb)/2+(1-var(--high))*var(--travel))] left-[calc(var(--thumb)/2+var(--low)*var(--travel))] h-1 -translate-y-1/2 bg-accent forced-colors:hidden" />
        <input
          {...scale}
          aria-label={`Lowest ${label}`}
          value={low}
          onChange={(event) =>
            setLow(Math.min(Number(event.target.value), high))
          }
          className={`${INPUT} peer/low left-0`}
        />
        <input
          {...scale}
          aria-label={`Highest ${label}`}
          value={high}
          onChange={(event) =>
            setHigh(Math.max(Number(event.target.value), low))
          }
          className={`${INPUT} peer/high right-0`}
        />
        <span
          className={`${DOT} left-[calc(var(--thumb)/2+var(--low)*var(--travel))] peer-focus-visible/low:outline-2`}
        />
        <span
          className={`${DOT} left-[calc(var(--thumb)*1.5+var(--high)*var(--travel))] peer-focus-visible/high:outline-2`}
        />
      </div>
      <span className="min-w-10 text-right text-meta text-text tabular-nums">
        {text}
      </span>
    </div>
  );
}
