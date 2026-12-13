import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Pencil } from "lucide-react";
import { Icon } from "./Icon";
import type { SaveState } from "./SaveStatus";

/** One rename as sent: Try again sends the same name, version and key, so the server applies it once. */
export type RenameAttempt = { name: string; version: number; key: string };

/** What sending a rename came to. A `final` refusal (a name another Deck has, a name that can't be used) isn't sent
 * again for the same text; another (the Deck changed meanwhile) is, once the Deck's version has moved. `gone`: the
 * page says what happened. */
export type RenameOutcome =
  | { kind: "saved" }
  | { kind: "refused"; message: string; final: boolean }
  | { kind: "unknown"; message: string }
  | { kind: "gone" };

type Rename =
  | { kind: "idle" }
  | { kind: "saving"; attempt: RenameAttempt }
  | {
      kind: "refused";
      name: string;
      version: number;
      message: string;
      final: boolean;
    }
  | { kind: "unknown"; attempt: RenameAttempt; message: string };

export type HeadingFieldState = {
  /** The name to show: the one being saved, refused or waiting for Try again, else the saved one. */
  value: string;
  error: string;
  invalid: boolean;
  busy: boolean;
  /** Grows with each refusal: the field takes focus again, with the refused text. */
  focusKey: number;
  onCommit: (text: string) => void;
  onRevert: () => void;
};

/**
 * A rename from a HeadingField, the same in every game: leaving the field or Enter saves a changed name, a blank or
 * unchanged one puts the saved name back, as Esc does. A refusal keeps the field focused with the typed text; leaving
 * it again with that text unchanged puts the saved name back instead of asking again, unless the refusal was the Deck
 * changing meanwhile and the Deck has since been read again. A request with no
 * answer shows "Not saved" with Try again, which sends the same attempt.
 */
export function useRename({
  name,
  version,
  send,
}: {
  /** The saved name. */
  name: string;
  version: number;
  send: (attempt: RenameAttempt) => Promise<RenameOutcome>;
}): { field: HeadingFieldState; save: SaveState } {
  const [state, setState] = useState<Rename>({ kind: "idle" });
  const [focusKey, setFocusKey] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function run(attempt: RenameAttempt) {
    setState({ kind: "saving", attempt });
    const outcome = await send(attempt);
    if (!mounted.current) return;
    if (outcome.kind === "refused") {
      setState({ ...outcome, name: attempt.name, version: attempt.version });
      setFocusKey((key) => key + 1);
    } else if (outcome.kind === "unknown")
      setState({ kind: "unknown", attempt, message: outcome.message });
    else setState({ kind: "idle" });
  }

  function commit(text: string) {
    if (state.kind === "saving") return;
    const next = text.trim();
    if (
      !next ||
      next === name ||
      // Sent again unchanged, a refusal would only come back: leaving puts the saved name back instead.
      (state.kind === "refused" &&
        next === state.name &&
        (state.final || state.version === version))
    ) {
      setState({ kind: "idle" });
      return;
    }
    void run(
      state.kind === "unknown" && state.attempt.name === next
        ? state.attempt
        : { name: next, version, key: crypto.randomUUID() }
    );
  }

  const field: HeadingFieldState = {
    value:
      state.kind === "idle"
        ? name
        : state.kind === "refused"
          ? state.name
          : state.attempt.name,
    error:
      state.kind === "refused" || state.kind === "unknown" ? state.message : "",
    invalid: state.kind === "refused" && state.final,
    busy: state.kind === "saving",
    focusKey,
    onCommit: commit,
    onRevert: () => {
      if (state.kind !== "saving") setState({ kind: "idle" });
    },
  };
  const save: SaveState =
    state.kind === "saving"
      ? { kind: "saving" }
      : state.kind === "unknown"
        ? { kind: "failed", retry: () => void run(state.attempt) }
        : state.kind === "refused"
          ? { kind: "failed", retry: null }
          : { kind: "saved" };
  return { field, save };
}

type Props = HeadingFieldState & {
  /** The field's accessible name, for example "Deck name". */
  label: string;
  /** The phone's pencil, for example "Rename Deck". */
  editLabel: string;
  headingRef?: Ref<HTMLHeadingElement>;
  maxLength?: number;
  /** Shown while the field is empty: a new Deck's "Name this deck" (#874). */
  placeholder?: string;
  /** Takes focus when the page opens: a new Deck's name. */
  autoFocus?: boolean;
  /** Beside the name, before its error: the save label. */
  children?: ReactNode;
};

/**
 * A page title you edit in place (the deck builder's Deck name): the h1 holds a text field drawn as the heading. At
 * rest it reads as the heading; hovering shows a faint box, focus the focus ring, and the text keeps the heading's
 * size, weight and place in every state. On a device without hover, a faded pencil beside it focuses the field and
 * selects the name. Enter or leaving saves (`onCommit`), Esc puts the name back (`onRevert`); after either, focus
 * rests on the heading. Lay it out in a wrapping flex row: its error takes a line of its own at the end.
 */
export function HeadingField({
  label,
  editLabel,
  value,
  error,
  invalid,
  busy,
  focusKey,
  onCommit,
  onRevert,
  headingRef,
  maxLength,
  placeholder,
  autoFocus,
  children,
}: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const reverting = useRef(false);
  const errorId = useId();
  useEffect(() => {
    if (focusKey) input.current?.focus();
  }, [focusKey]);
  const text = draft ?? value;
  // The same box on both: the hidden copy sizes the grid cell to the text, and the negative margins keep the text
  // where the heading's would be while the field's padding and border draw around it. The field is that much wider
  // than the cell (its 2 × 9 px of padding and border), so its text gets the whole cell. On a phone the field is a full
  // tap target, and its larger negative margin keeps the text in the same place.
  const box =
    "col-start-1 row-start-1 -mx-2.25 -my-1.25 rounded-control border px-2 py-1 phone:-my-2 phone:min-h-tap";
  return (
    <>
      <h1
        ref={(element) => {
          heading.current = element;
          if (typeof headingRef === "function") headingRef(element);
          else if (headingRef) headingRef.current = element;
        }}
        tabIndex={-1}
        className="m-0 inline-grid min-w-0 max-w-full grid-cols-[minmax(0,max-content)] text-display font-semibold outline-none"
      >
        {/* An empty field sizes to its placeholder through CSS, so the page's title (the h1's text) doesn't read it. */}
        <span
          aria-hidden="true"
          data-placeholder={placeholder}
          className={`${box} invisible min-w-0 overflow-hidden whitespace-pre border-transparent ${text ? "" : "before:content-[attr(data-placeholder)]"}`}
        >
          {text}{" "}
        </span>
        <input
          ref={input}
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={error ? errorId : undefined}
          aria-busy={busy || undefined}
          readOnly={busy}
          value={text}
          size={1}
          maxLength={maxLength}
          placeholder={placeholder}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="done"
          className={`${box} w-[calc(100%+1.125rem)] min-w-0 cursor-text border-transparent bg-transparent text-ellipsis text-text placeholder:text-text-subtle hover:border-border hover:bg-surface focus:bg-surface focus-visible:outline-offset-0 aria-invalid:border-danger aria-invalid:outline-danger`}
          onFocus={() => setDraft(value)}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // The Enter or Esc that ends an input method's composition belongs to the composition.
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              heading.current?.focus();
            } else if (event.key === "Escape") {
              event.preventDefault();
              reverting.current = true;
              heading.current?.focus();
            }
          }}
          onBlur={() => {
            setDraft(null);
            if (reverting.current) {
              reverting.current = false;
              onRevert();
            } else onCommit(text);
          }}
        />
      </h1>
      <button
        type="button"
        tabIndex={-1}
        aria-label={editLabel}
        className="m-0 hidden size-tap shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-text-subtle opacity-70 [@media(hover:none)]:inline-flex"
        onClick={() => {
          input.current?.focus();
          input.current?.select();
        }}
      >
        <Icon icon={Pencil} />
      </button>
      {children}
      {error && (
        <p
          id={errorId}
          role="alert"
          className={`order-last m-0 basis-full text-meta ${invalid ? "text-danger" : "text-warning"}`}
        >
          {error}
        </p>
      )}
    </>
  );
}
