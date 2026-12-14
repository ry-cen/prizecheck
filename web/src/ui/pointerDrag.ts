/** Pointer travel, in px, that turns a press into a drag. Less is a tap. */
export const DRAG_THRESHOLD = 6;

/** While a card is dragged the pointer shows a closed hand and nothing on the page selects as text. */
export function setDraggingLook(on: boolean) {
  document.body.style.cursor = on ? "grabbing" : "";
  document.body.style.userSelect = on ? "none" : "";
  document.body.style.setProperty("-webkit-user-select", on ? "none" : "");
}

/** Swallows the click that follows a drag's pointerup, so the drag doesn't also open the popup or the sheet. */
export function swallowNextClick() {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener("click", swallow, { capture: true, once: true });
  window.setTimeout(
    () => window.removeEventListener("click", swallow, { capture: true }),
    0
  );
}
