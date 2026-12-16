import React from "react";
import { Ellipsis, FolderInput, Pencil, Trash2 } from "lucide-react";
import { Icon } from "../ui/Icon";
import { Menu, MORE_BUTTON } from "../ui/Menu";

type Props = {
  /** The Location's full path, which names the menu's trigger. */
  path: string;
  /** While a change is saving, every item is disabled. */
  busy?: boolean;
  onRename: () => void;
  onMove: () => void;
  /** Left out where a Location can't be deleted from here (a Deck). */
  onDelete?: () => void;
  /** Why Delete can't run now: shown under it, and the item does nothing. */
  deleteReason?: string;
};

/** One Location's Rename, Move and Delete behind a ⋯ menu (#901), for both games' Location settings. */
export function LocationActionsMenu({
  path,
  busy = false,
  onRename,
  onMove,
  onDelete,
  deleteReason,
}: Props) {
  return (
    // data-location-actions lets a settings dialog give focus back to the trigger after a step.
    <div data-location-actions="" className="shrink-0">
      <Menu
        label={`More Actions for ${path}`}
        trigger={<Icon icon={Ellipsis} />}
        triggerClassName={MORE_BUTTON}
        items={[
          {
            label: "Rename",
            icon: Pencil,
            disabled: busy,
            onSelect: onRename,
          },
          {
            label: "Move",
            icon: FolderInput,
            disabled: busy,
            onSelect: onMove,
          },
          ...(onDelete
            ? [
                {
                  label: "Delete",
                  icon: Trash2,
                  tone: "danger" as const,
                  disabled: busy || deleteReason !== undefined,
                  description: deleteReason,
                  onSelect: onDelete,
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
