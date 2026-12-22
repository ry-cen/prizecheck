/** What the gateway says about who is signed in. Every game's page reads it. */
export type Session = {
  signedIn: boolean;
  userId: string | null;
  /** The signed-in email (#162); absent from older or test sessions. */
  email?: string | null;
  /** The name and picture from the latest provider sign-in (OAuth spec), for the avatar menu. */
  name?: string | null;
  image?: string | null;
};

/** Reads the session; rejects when it can't be read. */
export async function readSession(): Promise<Session> {
  const response = await fetch("/auth/session", { credentials: "same-origin" });
  return (await response.json()) as Session;
}

/** The signed-in collector's id, or null when signed out. */
export function signedInUser(session: Session): string | null {
  return session.signedIn && session.userId ? session.userId : null;
}

/** The provider picture, only as an https URL. The gateway checks its host too (auth/src/sessionView.ts); this
 * second check keeps anything else out of the avatar's <img>, as dev's ProfileBadge did. */
export function avatarImage(image: unknown): string | null {
  return typeof image === "string" && image.startsWith("https://")
    ? image
    : null;
}

/** Ends the session. Resolves false when it could not be ended. */
export async function requestSignOut(): Promise<boolean> {
  try {
    const response = await fetch("/auth/sign-out", {
      method: "POST",
      credentials: "same-origin",
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** The toast shown then, over whichever game's page asked. */
export const SIGN_OUT_FAILED = {
  message: "Couldn't sign out. Check your connection and try again.",
  sticky: true,
};

/**
 * Each game is its own document, so the browser's Back can show one again exactly as it was left, after the account
 * changed in the other. Calls `changed` with the session when the page comes back for someone other than `shown()`.
 * A read that fails leaves the page alone. Returns a function that stops watching.
 */
export function watchRestoredAccount(
  shown: () => string | null,
  changed: (session: Session) => void
): () => void {
  const check = async (event: PageTransitionEvent) => {
    if (!event.persisted) return;
    let session: Session;
    try {
      session = await readSession();
    } catch {
      return;
    }
    // A gateway error is JSON too, and says nothing about who is signed in.
    if (typeof session.signedIn !== "boolean") return;
    if (signedInUser(session) !== shown()) changed(session);
  };
  const onPageShow = (event: PageTransitionEvent) => void check(event);
  window.addEventListener("pageshow", onPageShow);
  return () => window.removeEventListener("pageshow", onPageShow);
}

// An account signed out on Riftbound's page, whose Pokémon drafts in this tab only Pokémon's page can clear.
const DEPARTED = "prizecheck:departed-account";
export function leaveDepartedAccount(userId: string): void {
  try {
    sessionStorage.setItem(DEPARTED, userId);
  } catch {
    /* Storage off: no drafts were kept either. */
  }
}
export function departedAccount(): string | null {
  try {
    return sessionStorage.getItem(DEPARTED);
  } catch {
    return null;
  }
}
/** Once its drafts are cleared. */
export function forgetDepartedAccount(): void {
  try {
    sessionStorage.removeItem(DEPARTED);
  } catch {
    /* Storage off. */
  }
}
