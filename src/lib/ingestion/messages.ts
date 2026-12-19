import type { Platform, PlatformErrorCode } from "./types";

export const EMPTY_INPUT_ERROR = "Enter a Lichess or Chess.com username.";
export const INVALID_USERNAME_ERROR =
  "Use letters, numbers, underscores, or hyphens (2-32 characters).";
export const RATE_LIMIT_ERROR = "Too many lookups. Try again in a moment.";
export const ALREADY_CACHED_ERROR =
  "This twin is already cached. Reload to play it.";

export function platformDisplayName(platform: Platform): string {
  return platform === "lichess" ? "Lichess" : "Chess.com";
}

export function otherPlatform(platform: Platform): Platform {
  return platform === "lichess" ? "chesscom" : "lichess";
}

export function platformErrorMessage(
  platform: Platform,
  code: PlatformErrorCode,
): string {
  const name = platformDisplayName(platform);
  switch (code) {
    case "not_found":
      return `Account not found on ${name}.`;
    case "rate_limited":
      return `${name} rate limit reached. Try again in a moment.`;
    case "upstream_error":
      return `Could not reach ${name}. Try again.`;
  }
}

export function platformFailureReason(code: PlatformErrorCode): string {
  switch (code) {
    case "not_found":
      return "account not found";
    case "rate_limited":
      return "rate limit reached";
    case "upstream_error":
      return "upstream error";
  }
}

export function partialFailureWarningMessage(
  failedPlatform: Platform,
  code: PlatformErrorCode,
): string {
  const failed = platformDisplayName(failedPlatform);
  const surviving = platformDisplayName(otherPlatform(failedPlatform));
  const reason = platformFailureReason(code);
  return `Could not load ${failed} (${reason}). Continuing with ${surviving}.`;
}

export function notEnoughGamesMessage(foundCount: number): string {
  return `Not enough games yet (found ${foundCount} of 100 required).`;
}

export function allTimeFallbackNoticeMessage(recentCount: number): string {
  return `Fewer than 100 qualifying games found in the last 24 months (found ${recentCount}). Including older games.`;
}

export function progressStatusMessage(
  loadedCount: number,
  syncingMore: boolean,
): string {
  if (syncingMore) {
    return `Loaded ${loadedCount} games (syncing more...)`;
  }
  return `Loaded ${loadedCount} games`;
}
