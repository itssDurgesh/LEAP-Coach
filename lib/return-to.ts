// Where to send a visitor after they sign in or sign up: set when a signed-out
// visitor presses "Enroll" in a topic preview, read once by the signed-in shell.
// Kept in sessionStorage so it survives the Google sign-in round trip but not a
// later visit. Only same-site paths are accepted.

const KEY = "leap:return-to";

export function rememberReturnTo(path: string) {
  if (!path.startsWith("/") || path.startsWith("//")) return;
  try {
    sessionStorage.setItem(KEY, path);
  } catch {
    /* private mode: the visitor lands on the dashboard instead */
  }
}

/** The remembered path, removed as it is read; null when there is none. */
export function takeReturnTo(): string | null {
  try {
    const path = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return path && path.startsWith("/") && !path.startsWith("//") ? path : null;
  } catch {
    return null;
  }
}
