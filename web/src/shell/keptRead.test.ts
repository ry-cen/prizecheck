import { describe, expect, it } from "vitest";
import { activationRead } from "./keptRead";

describe("activation reads", () => {
  it("leaves a successful or in-flight warm read alone on the first show", () => {
    expect(activationRead(false, false, false)).toBeNull();
  });
  it("retries a failed warm read normally on the first show", () => {
    expect(activationRead(false, true, false)).toBe(false);
  });
  it("keeps later reads quiet even when an earlier read failed", () => {
    expect(activationRead(true, false, false)).toBe(true);
    expect(activationRead(true, true, false)).toBe(true);
  });
  it("preserves paginated rows by skipping activation reads", () => {
    expect(activationRead(true, false, true)).toBeNull();
  });
});
