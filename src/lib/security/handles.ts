const HANDLE_PATTERN = /^[A-Za-z0-9_-]{2,32}$/;

/** Blank is allowed. Invalid characters or length return null. */
export function parsePlatformHandle(value: unknown): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return "";
  if (!HANDLE_PATTERN.test(trimmed)) return null;
  return trimmed;
}

export function handlePairKey(chesscom: string, lichess: string): string {
  return `${chesscom.toLowerCase()}|${lichess.toLowerCase()}`;
}
