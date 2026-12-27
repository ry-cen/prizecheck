/**
 * Which folded Settings sections are open (#900): opening one closes the others, except those with unsaved fields.
 * Without a section, it only closes them.
 */
export function revealSection<T>(
  open: ReadonlySet<T>,
  section: T | undefined,
  unsaved: ReadonlySet<T>
): ReadonlySet<T> {
  const kept = [...open].filter((other) => unsaved.has(other));
  return new Set(section === undefined ? kept : [...kept, section]);
}

/** A press on a section's title row. Closing a section leaves any other open one as it is. */
export function toggleSection<T>(
  open: ReadonlySet<T>,
  section: T,
  unsaved: ReadonlySet<T>
): ReadonlySet<T> {
  if (!open.has(section)) return revealSection(open, section, unsaved);
  const next = new Set(open);
  next.delete(section);
  return next;
}
