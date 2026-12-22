import { ChevronDown, Gamepad2 } from "lucide-react";
import { GAME_IDS, type GameId } from "../gameScope";
import { DEFAULT_PATH } from "../public/publicRoutes";
import { Icon } from "../ui/Icon";
import { Menu, VALUE_BUTTON } from "../ui/Menu";

/** Each game's name and the address its page opens at. */
export const GAMES: Record<GameId, { label: string; path: string }> = {
  pokemon: { label: "Pokémon", path: DEFAULT_PATH },
  riftbound: { label: "Riftbound", path: "/riftbound" },
};

const ICON_BUTTON =
  "inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-round border-0 bg-transparent p-0 text-text-muted hover:text-text phone:size-tap";

/**
 * The header's switch between the games. Each game is its own document, so choosing the other one loads its page.
 * `look` is the current game's name where the header has room for it, else an icon sized as its neighbours.
 */
export function GameSwitch({
  game,
  look,
}: {
  game: GameId;
  look: "name" | "icon";
}) {
  return (
    <Menu
      label={`Game: ${GAMES[game].label}`}
      triggerClassName={look === "name" ? VALUE_BUTTON : ICON_BUTTON}
      trigger={
        look === "name" ? (
          <>
            <span className="min-w-0 truncate">{GAMES[game].label}</span>
            <Icon icon={ChevronDown} size={14} />
          </>
        ) : (
          <Icon icon={Gamepad2} size={20} />
        )
      }
      items={GAME_IDS.map((id) => ({
        label: GAMES[id].label,
        checked: id === game,
        onSelect: () => {
          if (id !== game) location.assign(GAMES[id].path);
        },
      }))}
    />
  );
}
