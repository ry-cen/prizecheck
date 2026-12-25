/** Test-only: the galleries' steps after the first can be held back or made to fail. No transport or storage. */
let gate: Promise<void> | undefined;
let failures = 0;

/** Holds back every later step asked for from now on, until the returned function lets them go. */
export function holdLaterSteps(): () => void {
  let release!: () => void;
  gate = new Promise((resolve) => (release = resolve));
  return () => {
    gate = undefined;
    release();
  };
}
/** Fails the next later step. */
export function failLaterStep() {
  failures++;
}
/** What a fixture reader waits for before it answers a later step. */
export async function laterStep() {
  await gate;
  if (!failures) return;
  failures--;
  throw new Error("Synthetic step failure");
}
