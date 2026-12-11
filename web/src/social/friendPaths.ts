/** A Friend's Collection (#250): /friends/<Handle>. The Handle is the one the Friends drawer shows. */
export const FRIENDS_PATH = "/friends";

export function friendCollectionPath(handle: string): string {
  return `${FRIENDS_PATH}/${encodeURIComponent(handle)}`;
}

/** The Handle a Friend's Collection address names, or null for any other address. */
export function friendHandleAt(path: string): string | null {
  const match = /^\/friends\/([^/]+)$/.exec(path);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}
