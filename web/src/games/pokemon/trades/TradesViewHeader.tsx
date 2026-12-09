import { PageHeader } from "../../../shell/PageHeader";
import { Segmented } from "../../../ui/Segmented";
import { TRADES_PATH, TRADES_VIEWS, tradesViewPath } from "./tradeListModel";

/** The title and view switch share the same spacing in every Trades view. */
export function TradesViewHeader({
  selected = false,
  idBase,
  panelId,
  view,
  onNavigate,
}: {
  selected?: boolean;
  idBase: string;
  panelId: string;
  view: (typeof TRADES_VIEWS)[number]["value"];
  onNavigate: (to: string) => void;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 border-b border-border pb-4">
      <PageHeader title="Trades" level={selected ? 2 : 1} />
      <Segmented
        label="Trades view"
        idBase={idBase}
        panelId={panelId}
        value={view}
        onChange={(next) => onNavigate(tradesViewPath(next))}
        onReselect={selected ? () => onNavigate(TRADES_PATH) : undefined}
        options={TRADES_VIEWS}
      />
    </div>
  );
}
