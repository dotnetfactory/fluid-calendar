// Request counts per key, in fixed windows, kept in this server process.
// shortcut: each server process counts on its own, so N instances allow N times a limit; move the counts to a shared store if a limit must hold across instances
const MAX_KEYS = 10_000;
const windows = new Map<string, { count: number; resetAt: number }>();

// Counts one request under the key; true while its window holds at most `limit` of them
export function allowRequest(
  key: string,
  limit: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const current = windows.get(key);
  if (current && current.resetAt > now) {
    current.count += 1;
    return current.count <= limit;
  }

  windows.delete(key);
  if (windows.size >= MAX_KEYS) {
    for (const [other, window] of windows) {
      if (window.resetAt <= now) windows.delete(other);
    }
    // Still full: forget the oldest key, so memory stays bounded. Refusing new keys
    // instead would let a burst of new keys turn every other client away.
    if (windows.size >= MAX_KEYS) windows.delete(windows.keys().next().value!);
  }
  windows.set(key, { count: 1, resetAt: now + windowMs });
  return true;
}

// The client's address, from X-Real-IP or the first X-Forwarded-For entry; requests without
// either share one key. Behind a reverse proxy, have it set X-Real-IP and replace any
// X-Forwarded-For the client sent. Without one, a client can choose its own key, and the
// limit per address still applies.
export function clientAddress(request: Request): string {
  const address =
    request.headers.get("x-real-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    "unknown";
  // An IP address is at most 45 characters; cutting a longer header keeps keys small
  return address.slice(0, 64);
}
