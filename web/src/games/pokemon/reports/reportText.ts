import type { ReportView } from "../generated";
import type { MetadataReportView } from "../metadata_generated";
import type { PillTone } from "../../../ui/Pill";

/** The card a report names, as today's page wrote it ("Pikachu · Jungle #99"). */
export function reportLabel(report: ReportView): string {
  return report.kind === "printing"
    ? `${report.english_name || "Unnamed Printing"} · ${report.set_name || report.set_id || "Unknown set"} #${report.collector_number || "?"}`
    : `Edition of Printing ${report.printing_id || "?"}`;
}

export function reportKind(report: ReportView): string {
  return report.kind === "printing" ? "Missing Printing" : "Missing Edition";
}

/** What a card-detail report asks to fix, in the words of the card popup's report form. */
export function detailWhat(report: MetadataReportView): string {
  return report.target === "live" ? "Name, set or number" : "Price match";
}

export function detailIssue(report: MetadataReportView): string {
  return report.issue === "missing" ? "Missing" : "Incorrect";
}

const PROPOSED: Record<string, string> = {
  category: "Card type",
  name: "Name",
  set_code: "Set code",
  collector_number: "Collector number",
  product_id: "Product number",
  quote_variant: "Price variant",
};

/** The values a card-detail report proposes, labelled as the report form labels them ("Name: Furret, Collector number: 12"). */
export function detailProposal(report: MetadataReportView): string {
  return Object.entries(report.proposed)
    .map(
      ([key, value]) =>
        `${PROPOSED[key] ?? key}: ${key === "category" && value === "Pokemon" ? "Pokémon" : String(value)}`
    )
    .join(", ");
}

const STATUS: Record<string, { label: string; tone: PillTone }> = {
  pending: { label: "Pending", tone: "neutral" },
  needs_info: { label: "Needs information", tone: "warn" },
  approved: { label: "Approved", tone: "ok" },
  rejected: { label: "Rejected", tone: "bad" },
  superseded: { label: "Closed", tone: "neutral" },
};

/** A report's status in words, with the Pill tone that repeats it. */
export function reportStatus(status: string): {
  label: string;
  tone: PillTone;
} {
  return STATUS[status] ?? { label: status.replace("_", " "), tone: "neutral" };
}

/** A date in the collector's own locale, for example "Oct 13, 2026". */
export function reportDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
