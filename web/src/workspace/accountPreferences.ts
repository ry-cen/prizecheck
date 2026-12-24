import { useCallback, useEffect, useState } from "react";
import { scopedPrefix, type GameId } from "../gameScope";

/** A preference a game keeps on the account (#793), by name, and what it may be: its default and every value it takes.
 * The server reads its document by the same rules (api/app/core/inventory/preference_rules.py). */
export type PreferenceValue = string | boolean;
export type Fields = Readonly<Record<string, PreferenceValue>>;
export type PreferenceRules = Readonly<
  Record<
    string,
    { default: PreferenceValue; values: readonly PreferenceValue[] }
  >
>;

export const ON_OFF = { default: false, values: [false, true] } as const;
export const CARD_SIZE = {
  default: "small",
  values: ["small", "medium"],
} as const;
export const LAYOUT = {
  default: "spread",
  values: ["spread", "piles"],
} as const;

/** The account's preferences as the API answers them, and the command that changes some of them. */
export type AccountPreferences = {
  preferences: Record<string, unknown>;
  revision: number;
};
export type PreferencesCommand = {
  changes: Record<string, PreferenceValue>;
  first_upload: boolean;
  revision: number;
  idempotency_key: string;
};
/** How a page reaches its game's account preferences while signed in. */
export type PreferencesPort = {
  read: () => Promise<AccountPreferences>;
  write: (command: PreferencesCommand) => Promise<AccountPreferences>;
};

/** What this device remembers beside the choices it shows: the account revision it last took them from (null until it
 * has taken them once) and the changes made here that the account has not yet answered. */
type SyncState = { revision: number | null; unsent: Fields };

/** Where a signed-in collector's sync state for one game is kept in this browser. */
export const accountPreferencesKey = (userId: string, game: GameId) =>
  game === "pokemon"
    ? `prizecheck:account-preferences:v1:${userId}`
    : `${scopedPrefix(game, "account-preferences:v1")}${userId}`;

/** The game's preferences in `raw`, each one of its values; anything missing, unknown or malformed is left out. */
export function validFields(rules: PreferenceRules, raw: unknown): Fields {
  const stored =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return Object.fromEntries(
    Object.entries(rules).flatMap(([name, rule]) =>
      rule.values.some((value) => value === stored[name])
        ? [[name, stored[name] as PreferenceValue]]
        : []
    )
  );
}

/** Every preference the game keeps: the valid value in `raw`, or else its default. */
export function fullFields(rules: PreferenceRules, raw: unknown): Fields {
  return {
    ...Object.fromEntries(
      Object.entries(rules).map(([name, rule]) => [name, rule.default])
    ),
    ...validFields(rules, raw),
  };
}

/** The preferences whose value in `next` differs from `previous`. */
export function changedFields(previous: Fields, next: Fields): Fields {
  return Object.fromEntries(
    Object.entries(next).filter(([name, value]) => previous[name] !== value)
  );
}

/** `unsent` without the `sent` changes the account has now taken or refused; one changed again since stays. */
function withoutSent(unsent: Fields, sent: Fields): Fields {
  return Object.fromEntries(
    Object.entries(unsent).filter(([name, value]) => sent[name] !== value)
  );
}

/** The account refused the write as it stands (a 4xx other than sign-in, timeout or rate limit): sending it again would
 * fail again and hold back every later change. */
function refused(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    ![401, 408, 429].includes(status)
  );
}

function readSyncState(rules: PreferenceRules, key: string): SyncState {
  try {
    const stored = JSON.parse(window.localStorage.getItem(key) ?? "null");
    const revision = stored?.revision;
    return {
      revision:
        Number.isSafeInteger(revision) && revision >= 0 ? revision : null,
      unsent: validFields(rules, stored?.unsent),
    };
  } catch {
    return { revision: null, unsent: {} };
  }
}

function writeSyncState(key: string, state: SyncState) {
  try {
    window.localStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* The account still has every change it answered; unsent ones last for this visit. */
  }
}

/** Keeps one game's preferences in step with the account. The page shows `fields` at once, from this device's cache.
 * The first exchange either uploads the choices this device made (a first upload, which the account takes only while
 * it has none) or reads the account; after that the account wins, overlaid with changes made here that it hasn't
 * answered yet. Changes go out one write at a time, each naming only what changed. A failed exchange leaves the page as
 * it is and is retried with the next change or the next visit; a write the account refuses is dropped instead. */
export class PreferenceSync {
  fields: Fields;
  private state: SyncState;
  private synced = false;
  private sending = false;
  private uploadRefused = false;
  private onFields: ((fields: Fields) => void) | null = null;

  constructor(
    private readonly rules: PreferenceRules,
    private readonly port: PreferencesPort | undefined,
    private readonly key: string,
    initial: unknown
  ) {
    this.state = port
      ? readSyncState(rules, key)
      : { revision: null, unsent: {} };
    this.fields = { ...fullFields(rules, initial), ...this.state.unsent };
  }

  /** Starts exchanging with the account; `onFields` hears each answer that changes what the page shows. */
  start(onFields: (fields: Fields) => void) {
    this.onFields = onFields;
    this.send();
  }

  stop() {
    this.onFields = null;
  }

  /** The collector changed some preferences here: `fields` shows them at once and they go to the account. */
  change(changes: Fields) {
    const changed = changedFields(
      this.fields,
      validFields(this.rules, changes)
    );
    if (Object.keys(changed).length === 0) return;
    this.fields = { ...this.fields, ...changed };
    if (!this.port) return;
    this.state = {
      ...this.state,
      unsent: { ...this.state.unsent, ...changed },
    };
    writeSyncState(this.key, this.state);
    this.send();
  }

  /** The next exchange: a first upload, the unsent changes, or a read, or nothing when the account is in step. */
  private next(): Omit<PreferencesCommand, "idempotency_key"> | "read" | null {
    const { revision, unsent } = this.state;
    if (revision === null) {
      const chosen = this.uploadRefused
        ? {}
        : changedFields(fullFields(this.rules, {}), this.fields);
      if (Object.keys(chosen).length > 0)
        return { changes: chosen, first_upload: true, revision: 0 };
      return "read";
    }
    if (Object.keys(unsent).length > 0)
      return { changes: unsent, first_upload: false, revision };
    return this.synced ? null : "read";
  }

  private send() {
    if (!this.port || !this.onFields || this.sending) return;
    const next = this.next();
    if (next === null) return;
    this.sending = true;
    let request: Promise<AccountPreferences>;
    if (next === "read") {
      request = this.port.read();
    } else {
      // Each write names values, not steps, so sending one again converges: a retry needs no earlier key.
      request = this.port.write({
        ...next,
        idempotency_key: crypto.randomUUID(),
      });
    }
    request.then(
      (answer) => {
        this.sending = false;
        this.take(
          answer,
          next === "read" || next.first_upload ? {} : next.changes
        );
      },
      (error: unknown) => {
        this.sending = false;
        if (next === "read" || !refused(error)) return;
        if (next.first_upload) {
          this.uploadRefused = true;
        } else {
          this.state = {
            ...this.state,
            unsent: withoutSent(this.state.unsent, next.changes),
          };
          writeSyncState(this.key, this.state);
        }
        this.send();
      }
    );
  }

  /** Takes the account's answer: `sent` changes it has now answered leave the unsent ones, unless changed again since. */
  private take(answer: AccountPreferences, sent: Fields) {
    const unsent = withoutSent(this.state.unsent, sent);
    this.state = { revision: answer.revision, unsent };
    // An account no device has written to leaves nothing to remember: this device stays one that never synced.
    if (answer.revision > 0 || Object.keys(unsent).length > 0)
      writeSyncState(this.key, this.state);
    this.synced = true;
    const fields = {
      ...fullFields(this.rules, answer.preferences),
      ...unsent,
    };
    if (Object.keys(changedFields(this.fields, fields)).length > 0) {
      this.fields = fields;
      this.onFields?.(fields);
    }
    this.send();
  }
}

/** One game's preferences for the signed-in collector: drawn from `initial` (this device's cache) at once, then kept in
 * step with the account through `port` from the first time the page is `active`. Without a port they stay on this
 * device. `rules`, `port` and `key` are fixed for this instance. */
export function useAccountPreferences(
  rules: PreferenceRules,
  port: PreferencesPort | undefined,
  key: string,
  initial: () => unknown,
  active: boolean
) {
  const [sync] = useState(
    () => new PreferenceSync(rules, port, key, initial())
  );
  const [fields, setFields] = useState(sync.fields);
  useEffect(() => {
    if (!active) return;
    setFields(sync.fields);
    sync.start(setFields);
    return () => sync.stop();
  }, [sync, active]);
  const change = useCallback(
    (changes: Fields) => {
      sync.change(changes);
      setFields(sync.fields);
    },
    [sync]
  );
  return [fields, change] as const;
}
