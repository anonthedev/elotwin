import { platformErrorMessage } from "./messages";
import type { Platform, PlatformErrorCode } from "./types";

export class PlatformRequestError extends Error {
  readonly platform: Platform;
  readonly code: PlatformErrorCode;

  constructor(platform: Platform, code: PlatformErrorCode, cause?: unknown) {
    super(platformErrorMessage(platform, code));
    this.name = "PlatformRequestError";
    this.platform = platform;
    this.code = code;
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export function mapHttpStatusToErrorCode(status: number): PlatformErrorCode {
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  return "upstream_error";
}
