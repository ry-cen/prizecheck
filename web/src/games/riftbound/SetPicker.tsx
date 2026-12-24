import type { ReactNode, RefObject } from "react";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { failureKind, type CatalogSet } from "./catalog";
import type { useRead } from "./read";

/** The dialog the Set filter's chip opens, over the sets the caller read. `onChoose` gets null for Any Set. */
export function SetPicker<S extends Pick<CatalogSet, "id" | "name">>({
  open,
  sets,
  chosen,
  onChoose,
  onClose,
  returnFocus,
  signedOut,
}: {
  open: boolean;
  sets: ReturnType<typeof useRead<S[]>>;
  /** The chosen set's id, or "". */
  chosen: string;
  onChoose: (set: S | null) => void;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  /** Shown when the read was refused because nobody is signed in. */
  signedOut?: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      title="Choose a Set"
      onClose={onClose}
      returnFocus={returnFocus}
    >
      {sets.failed ? (
        signedOut && failureKind(sets.error) === "denied" ? (
          signedOut
        ) : (
          <div role="alert" className="flex flex-col items-start gap-3">
            <p className="m-0">Sets couldn't be loaded.</p>
            <Button onClick={sets.retry}>Retry</Button>
          </div>
        )
      ) : !sets.value ? (
        <p role="status">Loading sets…</p>
      ) : (
        <div className="flex flex-col gap-2">
          <Button aria-pressed={!chosen} onClick={() => onChoose(null)}>
            Any Set
          </Button>
          {sets.value.map((set) => (
            <Button
              key={set.id}
              aria-pressed={chosen === set.id}
              onClick={() => onChoose(set)}
            >
              {set.name}
            </Button>
          ))}
        </div>
      )}
    </Dialog>
  );
}
