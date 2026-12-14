import type { PulseCount } from "../../../social_generated";
export function itemTabName(
  label: string,
  count: PulseCount
): string | undefined {
  return count.needs_you
    ? `${label}, ${count.needs_you} need you: ${count.waiting ?? 0} waiting on you, ${count.unread ?? 0} with new messages`
    : undefined;
}
export const WAITING_LABELS: Record<string, string> = {
  answer: "Accept or Counter",
  fix_picks: "Update Picks",
  confirm_swap: "Confirm Swap",
  choose_written_off: "Keep or Remove",
  confirm_return: "Confirm Return",
  hand_over: "Hand Over",
  confirm_handover: "Confirm You Have Them",
  answer_more_time: "Answer More Time Request",
};

/** Loan requests are answered without offering the Trade counter action. */
export function waitingAction(kind: "trade" | "loan", step: string): string {
  return kind === "loan" && step === "answer"
    ? "Answer Loan"
    : (WAITING_LABELS[step] ?? "Review Agreement");
}
