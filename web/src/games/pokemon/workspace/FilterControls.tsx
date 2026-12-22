import React, { useContext, useEffect, useRef, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import type { CollectionSet } from "../collection_generated";
import { Button } from "../../../ui/Button";
import { ActiveCount, type FoldedFilter } from "../../../ui/FoldedFilters";
import { Dialog } from "../../../ui/Dialog";
import { Icon } from "../../../ui/Icon";
import { Select } from "../../../ui/Select";
import {
  DisplayControls,
  SortControl,
} from "../../../workspace/GalleryControls";
import { Badge } from "../inbox/Inbox";
import { RiftboundOn } from "../shell/riftboundOn";
import type { GalleryPrefs } from "./galleryPrefs";
import { MOBILE_QUERY } from "../../../workspace/media";
import {
  activeFilterCount,
  CATEGORY_OPTIONS,
  ELEMENTAL_TYPES,
  NO_FILTERS,
  type GalleryFilters,
} from "./collectionModel";

/** "Filters" or "Filters, 2 active". */
const activeName = (name: string, filters: GalleryFilters) => {
  const count = activeFilterCount(filters);
  return count ? `${name}, ${count} active` : undefined;
};

/** Phone header control that opens the Filters & display drawer: an icon with the active-filter count, so the
 * header's search keeps its room on a 375 px screen. Its name says it in words. Beside the game switch the count sits
 * over the button's corner, so the row still fits a 320 px screen. */
export const FiltersDrawerButton = React.forwardRef<
  HTMLButtonElement,
  { filters: GalleryFilters; open: boolean; onOpen: () => void }
>(function FiltersDrawerButton({ filters, open, onOpen }, ref) {
  const Count = useContext(RiftboundOn) ? Badge : ActiveCount;
  return (
    <Button
      ref={ref}
      className="relative shrink-0"
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={
        activeName("Filters & Display", filters) ?? "Filters & Display"
      }
      onClick={onOpen}
    >
      <Icon icon={SlidersHorizontal} />
      <Count count={activeFilterCount(filters)} />
    </Button>
  );
});

/** One filter: the kit Select with its label above it. */
function FilterSelect({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="min-w-40">
      <Select
        label={label}
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </Select>
    </div>
  );
}

/** The Set choices. A chosen set the view's list doesn't have (still loading, or remembered from elsewhere) is
 * offered as Selected Set, so no ID shows. */
function setOptions(chosen: string, sets: readonly CollectionSet[]) {
  const options = sets.map((set) => ({
    value: set.set_id,
    label: set.set_name,
  }));
  if (chosen && !sets.some((set) => set.set_id === chosen))
    options.push({ value: chosen, label: "Selected Set" });
  return options;
}

/** The desktop Filters panel's Set, Category and Elemental Type (FoldedFilters). */
export function foldedFilters(
  filters: GalleryFilters,
  sets: readonly CollectionSet[],
  onChange: (next: GalleryFilters) => void
): FoldedFilter[] {
  return [
    {
      label: "Set",
      select: true,
      options: [{ value: "", label: "All" }, ...setOptions(filters.set, sets)],
      value: filters.set,
      off: "",
      onChange: (set) => onChange({ ...filters, set }),
    },
    {
      label: "Category",
      options: [{ value: "", label: "All" }, ...CATEGORY_OPTIONS],
      value: filters.category,
      off: "",
      onChange: (category) =>
        onChange({
          ...filters,
          category: category as GalleryFilters["category"],
        }),
    },
    {
      label: "Elemental Type",
      options: [
        { value: "", label: "All" },
        ...ELEMENTAL_TYPES.map((type) => ({ value: type, label: type })),
      ],
      value: filters.type,
      off: "",
      onChange: (type) =>
        onChange({ ...filters, type: type as GalleryFilters["type"] }),
    },
  ];
}

/** The phone drawer's Set, Category and Elemental Type, one under another, then Clear Filters (which resets these
 * three only). The options come from collectionModel.ts. */
export function FilterControls({
  filters,
  sets,
  onChange,
}: {
  filters: GalleryFilters;
  /** The view's sets. */
  sets: readonly CollectionSet[];
  onChange: (next: GalleryFilters) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <FilterSelect
        label="Set"
        value={filters.set}
        onChange={(set) => onChange({ ...filters, set })}
      >
        <option value="">All</option>
        {setOptions(filters.set, sets).map((set) => (
          <option key={set.value} value={set.value}>
            {set.label}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Category"
        value={filters.category}
        onChange={(category) =>
          onChange({
            ...filters,
            category: category as GalleryFilters["category"],
          })
        }
      >
        <option value="">All</option>
        {CATEGORY_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect
        label="Elemental Type"
        value={filters.type}
        onChange={(type) =>
          onChange({ ...filters, type: type as GalleryFilters["type"] })
        }
      >
        <option value="">All</option>
        {ELEMENTAL_TYPES.map((type) => (
          <option key={type} value={type}>
            {type}
          </option>
        ))}
      </FilterSelect>
      <Button
        className="w-full"
        disabled={activeFilterCount(filters) === 0}
        onClick={() => onChange(NO_FILTERS)}
      >
        Clear Filters
      </Button>
    </div>
  );
}

/** The phone Filters & display drawer: the kit Dialog along the right edge. Changes apply at once and stay
 * after it closes. The kit moves focus in (its close button first), keeps Tab inside, closes on Escape and
 * the scrim, and returns focus to the opener; widening the window past a phone closes it. */
export function FiltersDrawer({
  opener,
  prefs,
  sets,
  onChange,
  onClose,
}: {
  opener: React.RefObject<HTMLButtonElement | null>;
  prefs: GalleryPrefs;
  sets: readonly CollectionSet[];
  onChange: (update: (previous: GalleryPrefs) => GalleryPrefs) => void;
  onClose: () => void;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const media = window.matchMedia(MOBILE_QUERY);
    const onMedia = () => {
      if (!media.matches) close.current();
    };
    media.addEventListener("change", onMedia);
    return () => media.removeEventListener("change", onMedia);
  }, []);

  return (
    <Dialog
      open
      onClose={onClose}
      returnFocus={opener}
      title="Filters & Display"
      closeLabel="Close Filters & Display"
      side="right"
    >
      <div className="flex flex-col gap-4">
        <FilterControls
          filters={prefs.filters}
          sets={sets}
          onChange={(filters) =>
            onChange((previous) => ({ ...previous, filters }))
          }
        />
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <h3 className="m-0 text-micro font-semibold tracking-[1.7px] text-text-subtle uppercase">
            Display
          </h3>
          <SortControl
            sort={prefs.sort}
            onChange={(sort) => onChange((previous) => ({ ...previous, sort }))}
          />
          <DisplayControls
            display={prefs.display}
            onChange={(display) =>
              onChange((previous) => ({ ...previous, display }))
            }
          />
        </div>
      </div>
    </Dialog>
  );
}
