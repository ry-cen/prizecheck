import { afterEach, expect, test, vi } from "vitest";
import {
  closeLayer,
  demoteLayer,
  installLayerRouter,
  layerAddress,
  layerEntry,
  openLayer,
  type LayerRouter,
} from "./historyLayers";

const stub = (): LayerRouter => ({
  open: vi.fn(() => "token"),
  close: vi.fn(),
  address: () => "/decks",
  entry: () => "entry-1",
  demote: vi.fn(),
});
let uninstall: (() => void) | null = null;
afterEach(() => uninstall?.());

test("without a router there is no entry to own", () => {
  expect(openLayer(() => {})).toBeNull();
  expect(layerAddress()).toBeNull();
  expect(layerEntry()).toBeNull();
  expect(() => closeLayer("token")).not.toThrow();
  expect(() => demoteLayer()).not.toThrow();
});

test("an installed router answers, and uninstalling clears only its own registration", () => {
  const first = stub();
  const second = stub();
  const removeFirst = installLayerRouter(first);
  expect(openLayer(() => {})).toBe("token");
  expect(layerAddress()).toBe("/decks");
  expect(layerEntry()).toBe("entry-1");
  uninstall = installLayerRouter(second);
  removeFirst();
  expect(openLayer(() => {})).toBe("token");
  expect(second.open).toHaveBeenCalledTimes(1);
  expect(first.open).toHaveBeenCalledTimes(1);
  closeLayer("token");
  expect(second.close).toHaveBeenCalledWith("token");
  uninstall();
  uninstall = null;
  expect(openLayer(() => {})).toBeNull();
});
