import { useEffect, useRef, useState } from "react";
import { editionLabel, errorText } from "../MetadataReview";
import {
  decideEditionProposals,
  getEditionProposalSets,
  getEditionProposals,
  type ProposalSetSummary,
  type ProposalSetView,
  type ProposalView,
} from "../../../metadata_generated";
import { Button } from "../../../ui/Button";
import { ScrollTable } from "../../../ui/ScrollTable";
import { TextArea } from "../../../ui/TextField";
import { useToast } from "../../../ui/Toast";
import {
  CARD_HEADING,
  FIELDS,
  ReviewCard,
  ReviewQueue,
  type QueueRow,
} from "./ReviewQueue";

const COLUMNS = ["Set", "Set ID", "Changes", "Proposals"] as const;

function row(set: ProposalSetSummary): QueueRow {
  return {
    key: set.set_id,
    label: set.set_name,
    card: set.set_name,
    setNumber: set.set_id,
    kind: `${set.corrections} to correct · ${set.additions} to add`,
    reports: String(set.corrections + set.additions),
    opened: null,
  };
}

const messages: Record<string, string> = {
  PROPOSALS_CHANGED:
    "These proposals changed since you opened the set. Review them again below before you decide.",
  NO_PROPOSALS: "This set has no proposals left. Close it to see the others.",
  UNKNOWN_PROPOSAL:
    "A proposal is no longer listed. Close this set and open it again.",
  CATALOG_UNAVAILABLE:
    "The catalog is not available yet. Try again in a moment.",
};
const proposalError = (failure: unknown) =>
  (failure instanceof Error && messages[failure.message]) || errorText(failure);

function change(item: ProposalView) {
  return item.kind === "correct_finish"
    ? `Correct ${editionLabel(item.sibling_descriptor)} to ${editionLabel(item.descriptor)} (${item.sub_type_name})`
    : `Add ${editionLabel(item.descriptor)} (${item.sub_type_name})`;
}

function product(item: ProposalView) {
  return `${item.product_name ?? "Unnamed product"}${item.product_number ? ` ${item.product_number}` : ""} (product ${item.product_id})`;
}

function offered(item: ProposalView) {
  return item.offered
    .map(
      (entry) =>
        `${entry.sub_type_name} ${entry.market_price == null ? "no market price" : `$${Number(entry.market_price).toFixed(2)}`}`
    )
    .join(" · ");
}

function SetCard({
  setId,
  title,
  onClose,
  onDecided,
}: {
  setId: string;
  title: string;
  onClose: () => void;
  onDecided: (message: string) => void;
}) {
  const reasonField = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<ProposalSetView | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getEditionProposals(setId)
      .then(setView)
      .catch((failure) => setError(proposalError(failure)));
  }, [setId]);

  async function decide(decision: "approve" | "reject") {
    if (!view) return;
    setBusy(true);
    setError("");
    try {
      const result = await decideEditionProposals(setId, {
        decision,
        keys: view.proposals.map((item) => item.key),
        evidence_digest: view.evidence_digest,
        reason: reason.trim(),
      });
      onDecided(
        decision === "approve"
          ? `${result.corrected} corrected and ${result.added} added. Prices follow the next binding pass.`
          : `${result.rejected} rejected.`
      );
    } catch (failure) {
      let shown = failure;
      if (failure instanceof Error && failure.message === "PROPOSALS_CHANGED") {
        // Show what the set holds now, so the next decision binds to it.
        try {
          setView(await getEditionProposals(setId));
        } catch (reload) {
          setView(null);
          shown = reload;
        }
      }
      setError(proposalError(shown));
      setBusy(false);
    }
  }

  const count = view?.proposals.length ?? 0;
  return (
    <ReviewCard title={title} onClose={onClose} focusRef={reasonField}>
      <p className="m-0 text-meta text-text-muted">
        TCGplayer prices these cards in a finish no Edition takes. A correction
        changes the Edition to the finish TCGplayer sells and keeps its
        holdings. An addition creates the Edition, mapped to the same product.
        One decision covers every proposal listed.
      </p>
      {view && (
        <ScrollTable label={`Proposals for ${title}`}>
          <thead>
            <tr>
              <th scope="col">Number</th>
              <th scope="col">Card</th>
              <th scope="col">Change</th>
              <th scope="col">TCGplayer product</th>
              <th scope="col">Subtypes and market prices</th>
            </tr>
          </thead>
          <tbody>
            {view.proposals.map((item) => (
              <tr key={item.key}>
                <td className="tabular-nums">{item.collector_number}</td>
                <td>{item.name}</td>
                <td>{change(item)}</td>
                <td>{product(item)}</td>
                <td>{offered(item)}</td>
              </tr>
            ))}
          </tbody>
        </ScrollTable>
      )}
      <h4 className={CARD_HEADING}>Decide the whole set</h4>
      <div className={FIELDS}>
        <TextArea
          ref={reasonField}
          label="Review reason"
          value={reason}
          maxLength={2000}
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          disabled={busy || !view || !reason.trim()}
          onClick={() => void decide("approve")}
        >
          Approve all {count}
        </Button>
        <Button
          variant="danger"
          disabled={busy || !view || !reason.trim()}
          onClick={() => void decide("reject")}
        >
          Reject all {count}
        </Button>
      </div>
      {error && (
        <p role="alert" className="m-0 text-meta text-danger">
          {error}
        </p>
      )}
    </ReviewCard>
  );
}

/** Owner controls' "TCGplayer finishes" view (#705): per set, the Editions TCGplayer's price subtypes say are missing
 * or priced from the wrong finish, with the product evidence, and one decision for the set. */
export function EditionProposals({ onChanged }: { onChanged: () => void }) {
  const [sets, setSets] = useState<ProposalSetSummary[]>([]);
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const toast = useToast();

  async function load() {
    try {
      const found = await getEditionProposalSets();
      setSets(found);
      setOpen((current) =>
        current && found.some((set) => set.set_id === current) ? current : null
      );
      setMessage("");
    } catch {
      setMessage("Unable to load the TCGplayer finish proposals.");
    }
  }
  useEffect(() => {
    void load();
  }, []);

  return (
    <ReviewQueue
      title="TCGplayer finishes"
      intro="Sets where a verified product's TCGplayer subtypes name a finish no Edition takes. Nothing changes until you decide."
      tableLabel="Sets with finish proposals"
      columns={COLUMNS}
      rows={sets.map(row)}
      emptyText="No set has a finish TCGplayer prices that no Edition takes."
      open={open}
      onOpen={setOpen}
      renderCard={(setId, close) => {
        const set = sets.find((entry) => entry.set_id === setId);
        return (
          set && (
            <SetCard
              key={setId}
              setId={setId}
              title={set.set_name}
              onClose={close}
              onDecided={(text) => {
                setOpen(null);
                toast.show({ message: `${set.set_name}: ${text}` });
                void load();
                onChanged();
              }}
            />
          )
        );
      }}
      onRefresh={() => void load()}
      status={message}
    />
  );
}
