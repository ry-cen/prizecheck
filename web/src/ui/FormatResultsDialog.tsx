import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";
import { Pill } from "./Pill";
import { TextField } from "./TextField";
import {
  cardIssues,
  dayText,
  deckIssues,
  statusOf,
  type FormatIssue,
  type FormatResult,
} from "./formatResult";

type Props<R extends FormatResult> = {
  open: boolean;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  /** The Format's name. */
  label: string;
  /** The result as of today. While `todayState` isn't "ready", only its date is used. */
  today: R;
  todayState?: "ready" | "checking" | "failed";
  disclaimer: string;
  /** What to call each Deck List line a card-level issue concerns. */
  names: ReadonlyMap<string, string>;
  /** Reads the result on another date. Null means no result for that date. */
  readOn: (asOf: string, signal: AbortSignal) => Promise<R | null>;
  /** What `readOn` answers about. A new key drops the picked date's answer and reads it again. */
  readKey: string;
  /** A line under the issues. */
  footer?: (result: R) => ReactNode;
  /** Reads today's result again. With it, a failed read of today or of a picked date offers Retry. */
  onRetry?: () => void;
};

/** What a read of a picked date answered; `key` names the read. */
type Answer<R> =
  { key: string; kind: "ready"; result: R } | { key: string; kind: "failed" };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A Format's result (#178): the "as of" date (today unless the collector picks another, with the future-rules note for
 * a later day), the deck-level and card-level issues with their plain reasons, and the advisory disclaimer. A date
 * other than today asks `readOn` for that day; the header keeps today's result.
 */
export function FormatResultsDialog<R extends FormatResult>({
  open,
  onClose,
  returnFocus,
  label,
  today,
  todayState = "ready",
  disclaimer,
  names,
  readOn,
  readKey,
  footer,
  onRetry,
}: Props<R>) {
  const [asOf, setAsOf] = useState(today.evaluated_on);
  // The page may pass a fresh reader on every render; only the date, `readKey` and Retry start a read.
  const reader = useRef(readOn);
  reader.current = readOn;
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<Answer<R> | null>(null);
  const status = useRef<HTMLDivElement>(null);
  const headingBase = useId();

  // Each opening starts on today.
  useEffect(() => {
    if (open) setAsOf(today.evaluated_on);
  }, [open]);

  /** The picked date's read, or null while the dialog shows today. */
  const picked =
    open && asOf !== today.evaluated_on && ISO_DATE.test(asOf)
      ? JSON.stringify([readKey, asOf, attempt])
      : null;
  useEffect(() => {
    setAnswer(null);
    if (picked === null) return;
    const controller = new AbortController();
    const settle = (next: Answer<R>) => {
      if (!controller.signal.aborted) setAnswer(next);
    };
    reader.current(asOf, controller.signal).then(
      (result) =>
        settle(
          result
            ? { key: picked, kind: "ready", result }
            : { key: picked, kind: "failed" }
        ),
      () => settle({ key: picked, kind: "failed" })
    );
    return () => controller.abort();
  }, [picked]);

  const read:
    { kind: "checking" } | { kind: "failed" } | { kind: "ready"; result: R } =
    // Today's check on its way means the Deck List may be changing, so a picked date waits for it too.
    todayState === "checking"
      ? { kind: "checking" }
      : picked !== null
        ? answer?.key === picked
          ? answer
          : { kind: "checking" }
        : todayState === "failed"
          ? { kind: "failed" }
          : { kind: "ready", result: today };
  const shown = read.kind === "ready" ? read.result : null;
  const day = picked === null ? null : dayText(asOf);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`${label} Result`}
      closeLabel="Close result"
      returnFocus={returnFocus}
    >
      <div className="flex flex-col gap-4 text-body">
        <div className="max-w-48">
          <TextField
            type="date"
            label="As Of"
            value={asOf}
            required
            onChange={(event) => setAsOf(event.target.value)}
          />
        </div>
        <div
          ref={status}
          role="status"
          tabIndex={onRetry ? -1 : undefined}
          className="flex flex-col gap-2"
        >
          {read.kind === "checking" ? (
            <p className="m-0 text-text-muted">
              {day ? `Checking ${day}…` : "Checking…"}
            </p>
          ) : read.kind === "failed" ? (
            <p className="m-0 text-warning">
              {day ? `The result for ${day}` : "The result"} couldn't be
              checked. Check your connection and try again.
            </p>
          ) : (
            <Summary result={read.result} label={label} />
          )}
        </div>
        {read.kind === "failed" && onRetry && (
          <div>
            <Button
              onClick={() => {
                // This button leaves the page once the read starts.
                status.current?.focus();
                if (picked === null) onRetry();
                else setAttempt((n) => n + 1);
              }}
            >
              Retry
            </Button>
          </div>
        )}
        {shown && (
          <>
            {shown.notes.map((note) => (
              <p key={note} className="m-0 text-meta text-warning">
                {note}
              </p>
            ))}
            <IssueList
              id={`${headingBase}-deck`}
              title="Deck Issues"
              issues={deckIssues(shown)}
              names={names}
              namesLines={false}
            />
            <IssueList
              id={`${headingBase}-card`}
              title="Card Issues"
              issues={cardIssues(shown)}
              names={names}
              namesLines
            />
            {footer?.(shown)}
          </>
        )}
        <p className="m-0 text-caption text-text-subtle">{disclaimer}</p>
      </div>
    </Dialog>
  );
}

function Summary({ result, label }: { result: FormatResult; label: string }) {
  const status = statusOf(result.status);
  return (
    <p className="m-0 flex flex-wrap items-center gap-2">
      <Pill tone={status.tone}>
        <span aria-hidden="true">{status.mark}&nbsp;</span>
        {status.text}
      </Pill>
      <span>
        in {label} as of {dayText(result.evaluated_on)}
        {result.issues.length === 0 && result.status === "legal"
          ? ". No issues found."
          : ""}
      </span>
    </p>
  );
}

function IssueList({
  id,
  title,
  issues,
  names,
  namesLines,
}: {
  id: string;
  title: string;
  issues: readonly FormatIssue[];
  names: ReadonlyMap<string, string>;
  /** Card-level issues name their cards; a deck-level issue is about the whole deck. */
  namesLines: boolean;
}) {
  if (!issues.length) return null;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h3 id={id} className="m-0 text-meta font-semibold text-text-muted">
        {title}
      </h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {issues.map((issue) => {
          const cards = namesLines
            ? issue.lines.flatMap((line) => names.get(line) || [])
            : [];
          return (
            <li
              key={`${issue.code}:${issue.reason}`}
              className="flex flex-col gap-1 rounded-control border border-border p-2"
            >
              <span className="flex flex-wrap items-center gap-2">
                <Pill
                  tone={issue.effect === "not_legal" ? "bad" : "unverified"}
                >
                  {issue.effect === "not_legal" ? "Not legal" : "Unknown"}
                </Pill>
                <span className="min-w-0 wrap-anywhere">{issue.reason}</span>
              </span>
              {issue.more ? (
                <More
                  label={issue.more.label}
                  items={
                    issue.more.reasons ??
                    // `names` is in the Deck List's order, which a long list is easier to follow in.
                    [...names].flatMap(([line, name]) =>
                      issue.lines.includes(line) ? name : []
                    )
                  }
                />
              ) : (
                cards.length > 0 && (
                  <span className="text-meta text-text-muted wrap-anywhere">
                    {cards.join(", ")}
                  </span>
                )
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** An issue's cards or reasons, shown once `label` is pressed. */
function More({ label, items }: { label: string; items: readonly string[] }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="inline-flex min-h-control max-w-full cursor-pointer items-center gap-1 rounded-control border-0 bg-transparent p-0 text-left font-sans text-meta font-semibold text-text phone:min-h-tap"
      >
        <span className="min-w-0 wrap-anywhere">{label}</span>
        <Icon
          icon={ChevronDown}
          className={open ? "shrink-0 rotate-180" : "shrink-0"}
        />
      </button>
      <ul
        id={id}
        hidden={!open}
        className="m-0 list-none p-0 text-meta text-text-muted"
      >
        {items.map((item) => (
          <li key={item} className="py-0.5 wrap-anywhere">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
