import { describe, expect, it } from "vitest";
import { attemptFor, keyFor, type Attempt } from "./attempt";

/** A server that applies each key once, as the idempotent write routes do, and can lose its next answer. */
function server() {
  const outcomes = new Map<string, { applied: number; command: unknown }>();
  let applied = 0;
  let loseNext = false;
  return {
    get applied() {
      return applied;
    },
    loseNextAnswer() {
      loseNext = true;
    },
    async send(command: unknown, key: string) {
      let outcome = outcomes.get(key);
      if (!outcome) {
        outcome = { applied: ++applied, command };
        outcomes.set(key, outcome);
      }
      if (loseNext) {
        loseNext = false;
        throw new Error("No answer");
      }
      return outcome;
    },
  };
}

/** A writer holding one attempt the way the dialogs do: dropped once the server answers, kept when it never did. */
function writer(api: ReturnType<typeof server>) {
  let held: Attempt<unknown> | null = null;
  return {
    async send(command: unknown) {
      const sent = (held = attemptFor(held, command));
      try {
        const outcome = await api.send(sent.command, sent.key);
        held = null;
        return outcome;
      } catch {
        return "unknown" as const;
      }
    },
  };
}

describe("attemptFor", () => {
  it("replays a command whose answer was lost under its key, so the server applies it once", async () => {
    const api = server();
    const write = writer(api);
    api.loseNextAnswer();
    expect(await write.send({ items: ["a"], revision: 3 })).toBe("unknown");
    const replay = await write.send({ items: ["a"], revision: 3 });
    expect(replay).toEqual({
      applied: 1,
      command: { items: ["a"], revision: 3 },
    });
    expect(api.applied).toBe(1);
  });

  it("sends a different command under a new key after a lost answer", async () => {
    const api = server();
    const write = writer(api);
    api.loseNextAnswer();
    await write.send({ items: ["a"], revision: 3 });
    expect(await write.send({ items: ["a"], revision: 4 })).toMatchObject({
      applied: 2,
    });
  });

  it("sends the same command again as a new command once the server has answered", async () => {
    const api = server();
    const write = writer(api);
    await write.send({ items: ["a"] });
    await write.send({ items: ["a"] });
    expect(api.applied).toBe(2);
  });

  it("matches a command by its content, not by the object holding it", () => {
    const held = attemptFor(null, { name: "Burn", lines: [{ quantity: "2" }] });
    expect(
      attemptFor(held, { name: "Burn", lines: [{ quantity: "2" }] }).key
    ).toBe(held.key);
    expect(
      attemptFor(held, { name: "Burn", lines: [{ quantity: "3" }] }).key
    ).not.toBe(held.key);
  });
});

describe("keyFor", () => {
  it("replays a record's command whose answer was lost under its key, and gives each record its own", async () => {
    const api = server();
    const keys = new Map<string, string>();
    api.loseNextAnswer();
    await expect(api.send("undo 1", keyFor(keys, "undo-1"))).rejects.toThrow();
    await api.send("undo 2", keyFor(keys, "undo-2"));
    await api.send("undo 1", keyFor(keys, "undo-1"));
    expect(api.applied).toBe(2);
  });

  it("gives a record a new key once its key is deleted", () => {
    const keys = new Map<string, string>();
    const first = keyFor(keys, "undo-1");
    keys.delete("undo-1");
    expect(keyFor(keys, "undo-1")).not.toBe(first);
  });
});
