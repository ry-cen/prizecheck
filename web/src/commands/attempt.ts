/** A command and the idempotency key it is sent under. The server applies a key once, so sending a command again
 * under its key after an answer that never came replays the first outcome instead of applying the command twice. */
export type Attempt<C> = Readonly<{ command: C; key: string }>;

/** The attempt to send `command` under: `held`, an earlier send of the same command whose answer never came, or else
 * a new key. Commands compare by their JSON, so they hold plain data. A writer holds the result until the server
 * answers, applied or refused, then drops it: the next send is a new command. */
export function attemptFor<C>(held: Attempt<C> | null, command: C): Attempt<C> {
  return held && JSON.stringify(held.command) === JSON.stringify(command)
    ? held
    : { command, key: crypto.randomUUID() };
}

/** The key for the command a record names, such as an Undo: the key an earlier send for that record used while its
 * answer never came, or else a new one, kept in `keys`. A writer deletes the record's key once the server answers. */
export function keyFor<Id>(keys: Map<Id, string>, id: Id): string {
  const key = keys.get(id) ?? crypto.randomUUID();
  keys.set(id, key);
  return key;
}
