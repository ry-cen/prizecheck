import { Fragment, useEffect, useId, useRef, type ReactNode } from "react";
import type { ReportView } from "../generated";
import type { MetadataReportView } from "../metadata_generated";
import { Button } from "../../../ui/Button";
import { Pill } from "../../../ui/Pill";
import { ScrollTable } from "../../../ui/ScrollTable";
import { TextArea } from "../../../ui/TextField";
import {
  detailIssue,
  detailProposal,
  detailWhat,
  reportDate,
  reportKind,
  reportLabel,
  reportStatus,
} from "./reportText";

/** The collector's two kinds of report, each newest first. */
export type ReportRows = {
  /** Missing-card reports, filed under Report a card. */
  missing: ReportView[];
  /** Card-detail reports, filed from a card in Catalog. */
  details: MetadataReportView[];
};
export type ReportKind = keyof ReportRows;
/** Each kind is read on its own: its rows, still loading, or failed with nothing read yet. A failed read keeps the
 * rows already shown. */
export type Reports = {
  [Kind in ReportKind]: ReportRows[Kind] | "loading" | "failed";
};

type Props = {
  reports: Reports;
  /** Reads a kind again after its read failed. */
  onRetry: (kind: ReportKind) => void;
  /** The report whose Reply row is open; one at a time. */
  openId: string | null;
  onToggle: (id: string) => void;
  /** Counts Reply openings; a row focuses its reply box once per count. */
  focusReply: number;
  claimReplyFocus: (count: number) => boolean;
  /** Reply drafts by report id, kept while a row is closed. */
  replies: Record<string, string>;
  onReply: (id: string, text: string) => void;
  /** The report whose reply is being sent. */
  sendingId: string | null;
  onSend: (kind: ReportKind, id: string) => void;
};

/** What a row and its conversation read from either kind of report. */
type Conversation = Pick<
  ReportView,
  "id" | "status" | "note" | "review_reason" | "created_at" | "updated_at"
>;

/**
 * My reports (#169, #774): one ScrollTable per kind of report the collector has sent, Missing cards (card, kind)
 * and Card details (what needs fixing, issue, proposed values), each with status, sent date and the owner's latest
 * response. A kind the collector has never used has no table, and a kind whose read failed says so with Retry
 * while the other kind still shows. A report that needs information has Reply, which opens a row under it with the
 * conversation and a reply box. The API keeps only the collector's latest note and the owner's latest reason, so
 * that is the conversation. The row is as wide as the table's visible area and stays at its left edge while the
 * table scrolls sideways.
 */
export function MyReports(props: Props) {
  const { reports } = props;
  const { missing, details } = reports;
  return (
    <>
      <p className="m-0 text-meta text-text-muted">
        To report a wrong detail on a card that exists, open the card in
        Catalog.
      </p>
      {missing === "loading" && details === "loading" ? (
        <p className="m-0 text-body text-text-muted">Loading your reports…</p>
      ) : isEmpty(missing) && isEmpty(details) ? (
        <p className="m-0 text-body text-text-muted">No reports yet.</p>
      ) : (
        <>
          <ReportTable
            kind="missing"
            title="Missing cards"
            headings={["Card", "Kind"]}
            rows={missing}
            onRetry={props.onRetry}
          >
            {Array.isArray(missing) &&
              missing.map((report) => (
                <ReportRow
                  key={report.id}
                  kind="missing"
                  report={report}
                  label={reportLabel(report)}
                  cells={[reportKind(report)]}
                  {...props}
                />
              ))}
          </ReportTable>
          <ReportTable
            kind="details"
            title="Card details"
            headings={["What needs fixing", "Issue", "Proposed"]}
            rows={details}
            onRetry={props.onRetry}
          >
            {Array.isArray(details) &&
              details.map((report) => (
                <ReportRow
                  key={report.id}
                  kind="details"
                  report={report}
                  label={detailWhat(report)}
                  cells={[
                    detailIssue(report),
                    <Wrapped key="proposed">
                      {detailProposal(report) || "—"}
                    </Wrapped>,
                  ]}
                  {...props}
                />
              ))}
          </ReportTable>
        </>
      )}
    </>
  );
}

/** One kind's table, its read still loading, or its failed read with Retry. A kind with no reports has no table. */
function ReportTable({
  kind,
  title,
  headings,
  rows,
  onRetry,
  children,
}: {
  kind: ReportKind;
  title: string;
  /** The columns before Status, Sent and Owner response; the first holds the row's label. */
  headings: string[];
  rows: Reports[ReportKind];
  onRetry: (kind: ReportKind) => void;
  /** The kind's rows, once read. */
  children: ReactNode;
}) {
  if (isEmpty(rows)) return null;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h2 className="m-0 text-body font-semibold">{title}</h2>
      {rows === "loading" ? (
        <p className="m-0 text-body text-text-muted">Loading…</p>
      ) : rows === "failed" ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="m-0 text-body text-danger">
            These reports couldn't be loaded.
          </p>
          <Button aria-label={`Retry ${title}`} onClick={() => onRetry(kind)}>
            Retry
          </Button>
        </div>
      ) : (
        <ScrollTable label={title}>
          <thead>
            <tr>
              {headings.map((heading) => (
                <th key={heading} scope="col">
                  {heading}
                </th>
              ))}
              <th scope="col">Status</th>
              <th scope="col">Sent</th>
              <th scope="col">Owner response</th>
              <th scope="col">
                <span className="sr-only">Reply</span>
              </th>
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </ScrollTable>
      )}
    </div>
  );
}

const isEmpty = (rows: Reports[ReportKind]) =>
  Array.isArray(rows) && rows.length === 0;

/** A fixed width that wraps, so long text makes the row taller, not the table wider. */
function Wrapped({ children }: { children: ReactNode }) {
  return (
    <span className="block w-64 whitespace-normal break-words">{children}</span>
  );
}

function ReportRow({
  kind,
  report,
  label,
  cells,
  openId,
  onToggle,
  replies,
  onReply,
  sendingId,
  onSend,
  focusReply,
  claimReplyFocus,
}: Props & {
  kind: ReportKind;
  report: Conversation;
  /** The first cell, and the name of the row's conversation. */
  label: string;
  /** The cells between the label and Status. */
  cells: ReactNode[];
}) {
  const rowId = useId();
  const status = reportStatus(report.status);
  const canReply = report.status === "needs_info";
  const open = canReply && openId === report.id;
  return (
    <Fragment>
      <tr>
        <td className="font-semibold">{label}</td>
        {cells.map((cell, index) => (
          <td key={index}>{cell}</td>
        ))}
        <td>
          <Pill tone={status.tone}>{status.label}</Pill>
        </td>
        <td>
          <time dateTime={report.created_at}>
            {reportDate(report.created_at)}
          </time>
        </td>
        <td>
          <Wrapped>{report.review_reason || "—"}</Wrapped>
        </td>
        <td>
          {canReply && (
            <Button
              aria-expanded={open}
              aria-controls={open ? rowId : undefined}
              onClick={() => onToggle(report.id)}
            >
              {open ? "Close" : "Reply"}
            </Button>
          )}
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={cells.length + 5} className="p-0">
            <ReplyCard
              id={rowId}
              report={report}
              label={label}
              text={replies[report.id] ?? ""}
              onText={(text) => onReply(report.id, text)}
              sending={sendingId === report.id}
              onSend={() => onSend(kind, report.id)}
              focusReply={focusReply}
              claimReplyFocus={claimReplyFocus}
            />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function ReplyCard({
  id,
  report,
  label,
  text,
  onText,
  sending,
  onSend,
  focusReply,
  claimReplyFocus,
}: {
  id: string;
  report: Conversation;
  label: string;
  text: string;
  onText: (text: string) => void;
  sending: boolean;
  onSend: () => void;
  focusReply: number;
  claimReplyFocus: (count: number) => boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  // Reply moves focus to the reply box; Close keeps it on the button, which stays where it was.
  useEffect(() => {
    if (claimReplyFocus(focusReply)) box.current?.focus();
  }, [focusReply, claimReplyFocus]);
  return (
    <div
      id={id}
      role="group"
      aria-label={`Conversation about ${label}`}
      className="sticky left-0 box-border flex w-[100cqw] flex-col gap-3 whitespace-normal break-words bg-surface p-4"
    >
      <ol
        aria-label="Conversation"
        className="m-0 flex list-none flex-col gap-2 p-0"
      >
        <li className="flex flex-col gap-0.5">
          <span className="text-caption text-text-muted">You</span>
          <p className="m-0 text-body">{report.note || "No note."}</p>
        </li>
        <li className="flex flex-col gap-0.5">
          <span className="text-caption text-text-muted">
            Owner · {reportDate(report.updated_at)}
          </span>
          <p className="m-0 text-body">{report.review_reason || "—"}</p>
        </li>
      </ol>
      <TextArea
        ref={box}
        label="Additional information"
        value={text}
        onChange={(event) => onText(event.target.value)}
        maxLength={2000}
        rows={3}
      />
      <div>
        <Button
          variant="primary"
          disabled={sending || !text.trim()}
          onClick={onSend}
        >
          Send information
        </Button>
      </div>
    </div>
  );
}
