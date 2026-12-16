import { createContext, useContext, useEffect } from "react";

type Report = (key: string, problem: string | null) => void;

/** A folded section's parts report a failed read here, so its closed summary can say so (#900). */
export const SummaryProblemContext = createContext<Report | null>(null);

export function useSummaryProblem(key: string, problem: string | null) {
  const report = useContext(SummaryProblemContext);
  useEffect(() => {
    report?.(key, problem);
  }, [report, key, problem]);
}
