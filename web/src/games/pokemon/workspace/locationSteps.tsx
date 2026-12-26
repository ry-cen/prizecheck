import React, { useState } from "react";
import { DeckError, editDeck } from "../decks_generated";
import {
  LocationError,
  type EditLocation,
  type TreeLocation,
} from "../../../location_generated";
import { deleteLocation, editLocation } from "../location_generated";
import { Button } from "../../../ui/Button";
import { TextField } from "../../../ui/TextField";
import { cleanLocationName } from "../../../workspace/locationNames";
import {
  STEP,
  STEP_ACTIONS,
  STEP_BUTTON,
  type RunLocationChange,
  type SendLocationMove,
} from "../../../workspace/locationMoveStep";
import {
  isDeck,
  locationErrorMessage,
  type ManageModel,
} from "../../../workspace/manageLocationsModel";

/** The Rename and Delete steps of one Location's settings dialog (#292), and how Pokémon sends its changes. */

/** Rename or move: Decks use the Deck command, every other Location the Location edit. */
const editNode = (node: TreeLocation, body: EditLocation) =>
  isDeck(node) ? editDeck(node.id, body) : editLocation(node.id, body);

export const sendMove: SendLocationMove<TreeLocation> = (
  node,
  move,
  idempotencyKey
) =>
  editNode(node, {
    parent_id: move.parentId,
    parent_version: move.parentVersion,
    version: node.version,
    conversion: move.conversion,
    idempotency_key: idempotencyKey,
  });

export const errorCode = (cause: unknown) =>
  (cause instanceof LocationError || cause instanceof DeckError) &&
  cause.status < 500
    ? cause.code
    : "";

export type StepProps = {
  node: TreeLocation;
  model: ManageModel<TreeLocation>;
  busy: boolean;
  run: RunLocationChange;
  setError: (text: string) => void;
  onCancel: () => void;
};

export function RenameStep({
  node,
  model,
  busy,
  run,
  setError,
  onCancel,
}: StepProps) {
  const [text, setText] = useState(node.name);
  const path = model.index.path(node.id);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = cleanLocationName(text);
    if (!cleaned) {
      setError(
        locationErrorMessage("INVALID_LOCATION_NAME", { action: "rename" })
      );
      return;
    }
    if (cleaned === node.name) {
      onCancel();
      return;
    }
    if (model.siblingNameTaken(cleaned, node.parent_id, node.id)) {
      setError(
        locationErrorMessage("LOCATION_NAME_CONFLICT", { action: "rename" })
      );
      return;
    }
    void run(
      "rename",
      () =>
        editNode(node, {
          name: cleaned,
          version: node.version,
          idempotency_key: crypto.randomUUID(),
        }),
      `Renamed ${node.name} to ${cleaned}.`
    );
  };
  return (
    <form className={STEP} aria-label={`Rename ${path}`} onSubmit={submit}>
      <p className="m-0">
        Rename <strong className="wrap-anywhere">{path}</strong>
      </p>
      <TextField
        label="New Name"
        autoFocus
        autoComplete="off"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className={STEP_ACTIONS}>
        <Button
          type="submit"
          variant="primary"
          className={STEP_BUTTON}
          disabled={busy}
        >
          Save Name
        </Button>
        <Button className={STEP_BUTTON} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function DeleteStep({ node, model, busy, run, onCancel }: StepProps) {
  const [text, setText] = useState("");
  const path = model.index.path(node.id);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (text !== node.name) return;
    void run(
      "delete",
      () =>
        deleteLocation(node.id, {
          name: text,
          version: node.version,
          idempotency_key: crypto.randomUUID(),
        }),
      `Deleted ${path}.`,
      { name: node.name }
    );
  };
  return (
    <form className={STEP} aria-label={`Delete ${path}`} onSubmit={submit}>
      <p className="m-0">
        Delete <strong className="wrap-anywhere">{path}</strong>? It is empty
        and has no child locations.
      </p>
      <TextField
        label={`Type ${node.name} to confirm`}
        autoFocus
        autoComplete="off"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <div className={STEP_ACTIONS}>
        <Button
          type="submit"
          variant="danger"
          className={STEP_BUTTON}
          disabled={busy || text !== node.name}
        >
          Delete Location
        </Button>
        <Button className={STEP_BUTTON} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
