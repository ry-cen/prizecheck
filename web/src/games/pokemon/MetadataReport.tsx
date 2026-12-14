import { useState, type FormEvent } from "react";
import {
  submitMetadataReport,
  type MetadataReportInput,
} from "./metadata_generated";
import { SelectBox } from "../../ui/Select";
import { TextArea } from "../../ui/TextField";

export type ReportableEdition = { id: string; label: string };

const reportErrors: Record<string, string> = {
  REPORT_LIMIT:
    "You have too many open card reports. Wait for the owner to review some.",
  INVALID_PROPOSAL:
    "One of the proposed values is not allowed. Check the formats and try again.",
  EDITION_REQUIRED: "Choose the Edition this report is about.",
  EDITION_PRINTING_MISMATCH: "That Edition does not belong to this Printing.",
  PRINTING_NOT_FOUND: "That Printing no longer exists in the catalog.",
};
const reportError = (error: unknown) =>
  error instanceof Error
    ? (reportErrors[error.message] ??
      "Unable to send the report. Please retry.")
    : "Unable to send the report. Please retry.";

export function MetadataReport({
  printingId,
  printingName,
  editions,
  initialEditionId,
}: {
  printingId: string;
  printingName: string;
  editions: ReportableEdition[];
  initialEditionId?: string | null;
}) {
  const [target, setTarget] = useState<"live" | "marketplace">(
    initialEditionId ? "marketplace" : "live"
  );
  const [issue, setIssue] = useState<"missing" | "incorrect">("incorrect");
  const [editionId, setEditionId] = useState(
    initialEditionId ?? editions[0]?.id ?? ""
  );
  // The picked Edition moved under an open form (#174): the typed text stays and the report follows it.
  const [followed, setFollowed] = useState(initialEditionId ?? null);
  if ((initialEditionId ?? null) !== followed) {
    setFollowed(initialEditionId ?? null);
    if (initialEditionId) setEditionId(initialEditionId);
  }
  const [productId, setProductId] = useState("");
  const [variant, setVariant] = useState("");
  const [category, setCategory] = useState("");
  const [name, setName] = useState("");
  const [setCode, setSetCode] = useState("");
  const [number, setNumber] = useState("");
  const [evidence, setEvidence] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    setBusy(true);
    const proposed: Record<string, unknown> = {};
    if (target === "marketplace") {
      if (productId.trim()) proposed.product_id = Number(productId);
      if (variant.trim()) proposed.quote_variant = variant.trim();
    } else {
      if (category) proposed.category = category;
      if (name.trim()) proposed.name = name.trim();
      if (setCode.trim()) proposed.set_code = setCode.trim();
      if (number.trim()) proposed.collector_number = number.trim();
    }
    const body: MetadataReportInput = {
      target,
      issue,
      printing_id: printingId,
      edition_id: target === "marketplace" ? editionId : null,
      proposed,
      evidence_url: evidence.trim() || null,
      note: note.trim(),
    };
    try {
      await submitMetadataReport(body);
      setMessage(
        "Submitted for owner review; nothing changes until approved. Follow it under Card Reports."
      );
      setProductId("");
      setVariant("");
      setCategory("");
      setName("");
      setSetCode("");
      setNumber("");
      setEvidence("");
      setNote("");
    } catch (error) {
      setMessage(reportError(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Report Card Details" className="metadata-report">
      <h4 className="mb-1">Report Card Details for {printingName}</h4>
      <p className="mb-3 text-text-muted">
        Reports go to the owner. They never change a card by themselves.
      </p>
      <form onSubmit={submit}>
        <label>
          What Needs Fixing{" "}
          <SelectBox
            value={target}
            onChange={(event) =>
              setTarget(event.target.value as "live" | "marketplace")
            }
          >
            <option value="live">Name, Set or Number</option>
            <option value="marketplace">Price Match</option>
          </SelectBox>
        </label>
        <label>
          Issue{" "}
          <SelectBox
            value={issue}
            onChange={(event) =>
              setIssue(event.target.value as "missing" | "incorrect")
            }
          >
            <option value="incorrect">Incorrect</option>
            <option value="missing">Missing</option>
          </SelectBox>
        </label>
        {target === "marketplace" ? (
          <>
            <label>
              Card Edition{" "}
              <SelectBox
                value={editionId}
                onChange={(event) => setEditionId(event.target.value)}
                required
              >
                {editions.map((edition) => (
                  <option key={edition.id} value={edition.id}>
                    {edition.label}
                  </option>
                ))}
              </SelectBox>
            </label>
            <label>
              Correct Product Number{" "}
              <input
                inputMode="numeric"
                pattern="[0-9]{1,10}"
                value={productId}
                onChange={(event) => setProductId(event.target.value)}
              />
            </label>
            <label>
              Correct Price Variant{" "}
              <input
                value={variant}
                pattern="[a-z0-9\-]{1,40}"
                maxLength={40}
                onChange={(event) => setVariant(event.target.value)}
              />
            </label>
          </>
        ) : (
          <>
            <label>
              Correct Card Type{" "}
              <SelectBox
                value={category}
                onChange={(event) => setCategory(event.target.value)}
              >
                <option value="">No Change</option>
                <option value="Pokemon">Pokémon</option>
                <option>Trainer</option>
                <option>Energy</option>
              </SelectBox>
            </label>
            <label>
              Correct Name{" "}
              <input
                value={name}
                maxLength={160}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              Correct Set Code{" "}
              <input
                value={setCode}
                pattern="[A-Za-z0-9\-]{1,10}"
                maxLength={10}
                onChange={(event) => setSetCode(event.target.value)}
              />
            </label>
            <label>
              Correct Collector Number{" "}
              <input
                value={number}
                maxLength={20}
                onChange={(event) => setNumber(event.target.value)}
              />
            </label>
          </>
        )}
        <label>
          Evidence Link{" "}
          <input
            type="url"
            value={evidence}
            onChange={(event) => setEvidence(event.target.value)}
          />
        </label>
        <TextArea
          label="Note"
          value={note}
          maxLength={2000}
          onChange={(event) => setNote(event.target.value)}
        />
        <button type="submit" disabled={busy}>
          Send Report
        </button>
      </form>
      <p role="status">{message}</p>
    </section>
  );
}
