import React, { useMemo } from "react";
import { Button } from "../../../ui/Button";
import { Dialog } from "../../../ui/Dialog";
import { ScrollArea } from "../../../ui/ScrollArea";
import { plural } from "../../../workspace/galleryModel";
import { KitLayer } from "../../../workspace/KitLayer";
import { Feedback, LIST, LIST_BOX } from "../../../workspace/MoveDialog";
import { groupRemovalRows, type RemovalRow } from "./inventoryActionsModel";

type RemovalProps = {
  rows: RemovalRow[];
  copies: number;
  busy: boolean;
  progress: string;
  error: string;
  onConfirm: () => void;
  onCancel: (forced?: boolean) => void;
  returnFocus?: React.RefObject<HTMLElement | null>;
};

/** Actions → Inventory Removal: confirms each Card Edition, quantity and source Location, in the kit
 * Dialog (#165). Cancel takes focus first. */
export function RemovalDialog({
  rows,
  copies,
  busy,
  progress,
  error,
  onConfirm,
  onCancel,
  returnFocus,
}: RemovalProps) {
  const groups = useMemo(() => groupRemovalRows(rows), [rows]);
  return (
    <KitLayer>
      <Dialog
        open
        returnFocus={returnFocus}
        onClose={() => {
          if (!busy) onCancel();
        }}
        title={`Remove ${plural(copies, "Copy", "Copies")} from Your Collection`}
        history
      >
        <div className="flex flex-col gap-3">
          <p className="m-0 text-meta text-text-muted">
            These copies leave your tracked Collection. You can undo this for
            ten minutes.
          </p>
          <ScrollArea
            className={LIST_BOX}
            viewportClassName="p-1"
            bothAxes
            viewportProps={{
              role: "group",
              "aria-label": "Copies to Remove",
              tabIndex: 0,
            }}
          >
            {groups.map((group) => (
              <div key={group.locationId} className="p-2">
                <h3 className="m-0 mb-1 text-meta font-semibold wrap-anywhere">
                  {group.path}
                </h3>
                <ul className={LIST}>
                  {group.rows.map((row) => (
                    <li key={row.key} className="text-meta">
                      <span className="font-semibold tabular-nums">
                        {row.quantity.toLocaleString("en-US")} ×
                      </span>{" "}
                      {row.card}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </ScrollArea>
          <Feedback progress={progress} error={error} />
          <div className="flex justify-end gap-2">
            <Button
              data-autofocus
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onCancel();
              }}
            >
              Cancel
            </Button>
            <Button
              variant="danger"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onConfirm();
              }}
            >
              Remove {plural(copies, "Copy", "Copies")}
            </Button>
          </div>
        </div>
      </Dialog>
    </KitLayer>
  );
}
