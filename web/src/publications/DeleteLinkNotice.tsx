import { Button } from "../ui/Button";
import { revokeUnfinished, type PublicationRead } from "./publication";

/** Whether a Deck's public link may still open: null while that isn't known, when a delete must wait rather than end a link unannounced. */
export function isPublished(publication: PublicationRead): boolean | null {
  return publication.kind === "ready"
    ? publication.status.token !== null || revokeUnfinished(publication.status)
    : null;
}

/** In a delete confirmation: deleting a published Deck unpublishes it (#1040). Shows nothing for one that isn't. */
export function DeleteLinkNotice({
  publication,
  onRetry,
}: {
  publication: PublicationRead;
  onRetry: () => void;
}) {
  if (publication.kind === "failed")
    return (
      <div role="alert" className="flex flex-wrap items-center gap-2 text-body">
        <span>Couldn't check whether this Deck is published.</span>
        <Button onClick={onRetry}>Retry</Button>
      </div>
    );
  if (!isPublished(publication)) return null;
  return (
    <p className="m-0 text-body text-warning">
      This Deck is published. Its public link will stop working for good.
    </p>
  );
}
