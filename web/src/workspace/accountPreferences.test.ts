// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import {
  CARD_SIZE,
  ON_OFF,
  PreferenceSync,
  type AccountPreferences,
  type Fields,
  type PreferenceRules,
  type PreferencesCommand,
  type PreferencesPort,
} from "./accountPreferences";

const RULES: PreferenceRules = {
  sort: {
    default: "name-asc",
    values: ["name-asc", "set-asc", "quantity-desc"],
  },
  card_size: CARD_SIZE,
  names: ON_OFF,
};
const DEFAULTS = { sort: "name-asc", card_size: "small", names: false };
const KEY = "prizecheck:account-preferences:v1:u1";

/** A fake account: reads and writes answer only when the test settles them, last writer wins per preference. */
function account(initial: Record<string, unknown> = {}, revision = 0) {
  const state = {
    document: { ...initial } as Record<string, unknown>,
    revision,
  };
  const pending: {
    kind: "read" | "write";
    command?: PreferencesCommand;
    resolve: (answer: AccountPreferences) => void;
    reject: (error: Error) => void;
  }[] = [];
  const answer = () => ({
    preferences: { ...DEFAULTS, ...state.document },
    revision: state.revision,
  });
  const port: PreferencesPort = {
    read: () =>
      new Promise((resolve, reject) =>
        pending.push({ kind: "read", resolve, reject })
      ),
    write: (command) =>
      new Promise((resolve, reject) =>
        pending.push({ kind: "write", command, resolve, reject })
      ),
  };
  return {
    port,
    state,
    pending,
    /** Answers the oldest request as the server would. */
    async settle() {
      const request = pending.shift()!;
      if (request.kind === "write") {
        const { changes, first_upload } = request.command!;
        // A first upload reaches only an account with no preferences yet.
        const applied =
          first_upload && Object.keys(state.document).length > 0
            ? []
            : Object.entries(changes);
        if (applied.some(([name, value]) => state.document[name] !== value)) {
          state.document = {
            ...state.document,
            ...Object.fromEntries(applied),
          };
          state.revision += 1;
        }
      }
      request.resolve(answer());
      await Promise.resolve();
      await Promise.resolve();
    },
    async fail() {
      pending.shift()!.reject(new Error("unreachable"));
      await Promise.resolve();
      await Promise.resolve();
    },
    /** Answers the oldest request with an HTTP error, as the generated clients throw it. */
    async refuse(status: number) {
      pending.shift()!.reject(Object.assign(new Error("refused"), { status }));
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

function engine(port: PreferencesPort | undefined, initial: unknown = {}) {
  const shown: Fields[] = [];
  const sync = new PreferenceSync(RULES, port, KEY, initial);
  sync.start((fields) => shown.push(fields));
  return { sync, shown };
}

afterEach(() => localStorage.clear());

test("a device that never synced uploads only the choices it made, once, then shows the account's", async () => {
  const remote = account();
  const { sync } = engine(remote.port, {
    ...DEFAULTS,
    sort: "set-asc",
    names: true,
  });
  expect(remote.pending.map((request) => request.command)).toEqual([
    {
      changes: { sort: "set-asc", names: true },
      first_upload: true,
      revision: 0,
      idempotency_key: expect.any(String),
    },
  ]);
  await remote.settle();
  expect(sync.fields).toEqual({ ...DEFAULTS, sort: "set-asc", names: true });
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({
    revision: 1,
    unsent: {},
  });

  // The next visit reads the account and never uploads again.
  const again = account(remote.state.document, remote.state.revision);
  engine(again.port, { ...DEFAULTS, sort: "set-asc", names: true });
  expect(again.pending.map((request) => request.kind)).toEqual(["read"]);
});

test("a second device's first upload changes nothing on an account that has preferences; the device takes the account's", async () => {
  const remote = account({ sort: "quantity-desc" }, 1);
  const { sync, shown } = engine(remote.port, {
    ...DEFAULTS,
    sort: "set-asc",
    card_size: "medium",
  });
  await remote.settle();
  expect(remote.state).toEqual({
    document: { sort: "quantity-desc" },
    revision: 1,
  });
  expect(sync.fields).toEqual({ ...DEFAULTS, sort: "quantity-desc" });
  expect(shown).toEqual([sync.fields]);
});

test("reading an account no device has written to stores nothing in this browser", async () => {
  const remote = account();
  const { sync } = engine(remote.port, DEFAULTS);
  await remote.settle();
  expect(sync.fields).toEqual(DEFAULTS);
  expect(localStorage.length).toBe(0);
});

test("a device with nothing chosen reads the account instead of uploading defaults", async () => {
  const remote = account({ card_size: "medium" }, 4);
  const { sync, shown } = engine(remote.port, DEFAULTS);
  expect(remote.pending.map((request) => request.kind)).toEqual(["read"]);
  await remote.settle();
  expect(sync.fields).toEqual({ ...DEFAULTS, card_size: "medium" });
  expect(shown).toHaveLength(1);
});

test("after the first sync the account wins over this device's cache", async () => {
  localStorage.setItem(KEY, JSON.stringify({ revision: 3, unsent: {} }));
  const remote = account({ sort: "quantity-desc" }, 5);
  const { sync } = engine(remote.port, {
    ...DEFAULTS,
    sort: "set-asc",
    names: true,
  });
  expect(sync.fields).toEqual({ ...DEFAULTS, sort: "set-asc", names: true }); // drawn from the cache at once
  await remote.settle();
  expect(sync.fields).toEqual({ ...DEFAULTS, sort: "quantity-desc" });
});

test("a change made while a write is out goes next, naming only itself, and is never undone by the earlier answer", async () => {
  localStorage.setItem(KEY, JSON.stringify({ revision: 1, unsent: {} }));
  const remote = account({}, 1);
  const { sync, shown } = engine(remote.port, DEFAULTS);
  await remote.settle(); // the read
  sync.change({ sort: "set-asc" });
  sync.change({ card_size: "medium" });
  expect(remote.pending.map((request) => request.command?.changes)).toEqual([
    { sort: "set-asc" },
  ]);
  await remote.settle();
  // The first answer doesn't know card_size yet; the page keeps showing the collector's choice.
  expect(shown.at(-1)).toBeUndefined();
  expect(sync.fields).toEqual({
    ...DEFAULTS,
    sort: "set-asc",
    card_size: "medium",
  });
  expect(remote.pending.map((request) => request.command)).toEqual([
    {
      changes: { card_size: "medium" },
      first_upload: false,
      revision: 2,
      idempotency_key: expect.any(String),
    },
  ]);
  await remote.settle();
  expect(remote.state.document).toEqual({
    sort: "set-asc",
    card_size: "medium",
  });
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({
    revision: 3,
    unsent: {},
  });
});

test("another device's change arrives with the answer to this one's", async () => {
  localStorage.setItem(KEY, JSON.stringify({ revision: 1, unsent: {} }));
  const remote = account({}, 1);
  const { sync } = engine(remote.port, DEFAULTS);
  await remote.settle();
  remote.state.document.names = true; // the phone
  remote.state.revision = 2;
  sync.change({ sort: "set-asc" });
  await remote.settle();
  expect(sync.fields).toEqual({ ...DEFAULTS, sort: "set-asc", names: true });
});

test("an unreachable account leaves the page as it is; the change is kept and sent with the next one, then on the next visit", async () => {
  localStorage.setItem(KEY, JSON.stringify({ revision: 2, unsent: {} }));
  const remote = account({}, 2);
  const { sync } = engine(remote.port, { ...DEFAULTS, names: true });
  await remote.fail();
  expect(sync.fields).toEqual({ ...DEFAULTS, names: true });
  sync.change({ sort: "set-asc" });
  const first = remote.pending[0].command!;
  await remote.fail();
  expect(sync.fields).toEqual({ ...DEFAULTS, names: true, sort: "set-asc" });
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({
    revision: 2,
    unsent: { sort: "set-asc" },
  });

  const later = account({}, 2);
  const visit = engine(later.port, {
    ...DEFAULTS,
    names: true,
    sort: "set-asc",
  });
  expect(later.pending[0].command).toEqual({
    ...first,
    idempotency_key: expect.any(String),
  });
  await later.settle();
  expect(visit.sync.fields).toEqual({ ...DEFAULTS, sort: "set-asc" });
  expect(later.state.document).toEqual({ sort: "set-asc" });
});

test("a change the account refuses is dropped, so later changes still reach it", async () => {
  localStorage.setItem(KEY, JSON.stringify({ revision: 2, unsent: {} }));
  const remote = account({}, 2);
  const { sync } = engine(remote.port);
  await remote.settle();
  sync.change({ sort: "set-asc" });
  await remote.refuse(422);
  expect(remote.pending).toEqual([]);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({
    revision: 2,
    unsent: {},
  });
  sync.change({ names: true });
  expect(remote.pending[0].command!.changes).toEqual({ names: true });
  await remote.settle();
  expect(remote.state.document).toEqual({ names: true });
});

test("a change refused for sign-in, a timeout or the rate limit is kept for the next try", async () => {
  for (const status of [401, 408, 429]) {
    localStorage.setItem(KEY, JSON.stringify({ revision: 2, unsent: {} }));
    const remote = account({}, 2);
    const { sync } = engine(remote.port);
    await remote.settle();
    sync.change({ sort: "set-asc" });
    await remote.refuse(status);
    sync.change({ names: true });
    expect(remote.pending[0].command!.changes).toEqual({
      sort: "set-asc",
      names: true,
    });
    localStorage.clear();
  }
});

test("a refused first upload falls back to reading the account", async () => {
  const remote = account({}, 0);
  const { sync } = engine(remote.port, { ...DEFAULTS, names: true });
  await remote.refuse(422);
  expect(remote.pending.map((request) => request.kind)).toEqual(["read"]);
  await remote.settle();
  expect(sync.fields).toEqual(DEFAULTS);
});

test("without an account the preferences stay on this device and nothing is stored for the account", async () => {
  const set = vi.spyOn(Storage.prototype, "setItem");
  const { sync, shown } = engine(undefined, { sort: "set-asc", names: "yes" });
  expect(sync.fields).toEqual({ ...DEFAULTS, sort: "set-asc" });
  sync.change({ card_size: "medium", sort: "price-desc" });
  expect(sync.fields).toEqual({
    ...DEFAULTS,
    sort: "set-asc",
    card_size: "medium",
  });
  expect(shown).toEqual([]);
  expect(set).not.toHaveBeenCalled();
  set.mockRestore();
});

test("stopped, an answer is still kept but no longer shown", async () => {
  const remote = account({ names: true }, 1);
  const { sync, shown } = engine(remote.port, DEFAULTS);
  sync.stop();
  await remote.settle();
  expect(shown).toEqual([]);
  expect(sync.fields).toEqual({ ...DEFAULTS, names: true });
});
