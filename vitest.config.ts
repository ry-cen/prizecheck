import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: [
      "auth/tests/**/*.test.ts",
      "web/src/gameScope.test.ts",
      "web/src/shell/**/*.test.ts",
      "web/src/shell/**/*.test.tsx",
      "web/src/games/pokemon/**/*.test.ts",
      "web/src/games/pokemon/**/*.test.tsx",
      "web/src/games/riftbound/**/*.test.ts",
      "web/src/catalog/**/*.test.ts",
      "web/src/commands/**/*.test.ts",
      "web/src/games/pokemon/decks/**/*.test.ts",
      "web/src/games/pokemon/loans/**/*.test.ts",
      "web/src/games/pokemon/owner/**/*.test.ts",
      "web/src/games/pokemon/reports/**/*.test.ts",
      "web/src/games/pokemon/reports/**/*.test.tsx",
      "web/src/games/pokemon/scanner/**/*.test.ts",
      "web/src/social/**/*.test.ts",
      "web/src/games/pokemon/sorting/**/*.test.ts",
      "web/src/games/pokemon/trades/**/*.test.ts",
      "web/src/games/pokemon/threads/**/*.test.ts",
      "web/src/ui/**/*.test.ts",
      "web/src/workspace/**/*.test.ts",
      "web/src/workspace/**/*.test.tsx",
    ],
    testTimeout: 15_000,
    // `npm run verify -- --fast` runs vitest with --tags-filter=!slow. A slow file (`// @module-tag slow`) or test
    // (`tags: ["slow"]`) names its category in a comment: process, wall-clock, capacity or sleep.
    tags: [
      {
        name: "slow",
        description:
          "launches real processes, waits out real time, sleeps or builds capacity-sized data; left out by --fast",
      },
    ],
  },
});
