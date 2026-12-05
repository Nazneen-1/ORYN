export function getRemainingSeconds(expiresAtIso: string, nowMs: number): number {
  const diffMs = new Date(expiresAtIso).getTime() - nowMs;
  return Math.max(0, Math.ceil(diffMs / 1000));
}

export function formatCountdown(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
