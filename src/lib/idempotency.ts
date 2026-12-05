const KEY_PREFIX = "oryn:confirm-idempotency:";

/**
 * Returns a stable idempotency key for a given hold confirmation attempt so
 * retries after network hiccups or duplicate clicks reuse the exact same key.
 */
export function getOrCreateConfirmKey(holdId: string): string {
  const storageKey = `${KEY_PREFIX}${holdId}`;
  try {
    const existing = window.sessionStorage.getItem(storageKey);
    if (existing) {
      return existing;
    }
    const created = crypto.randomUUID();
    window.sessionStorage.setItem(storageKey, created);
    return created;
  } catch {
    return crypto.randomUUID();
  }
}

export function clearConfirmKey(holdId: string): void {
  try {
    window.sessionStorage.removeItem(`${KEY_PREFIX}${holdId}`);
  } catch {
    // Ignore storage access failures in restricted browser modes.
  }
}
