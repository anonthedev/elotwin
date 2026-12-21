import { parsePlatformHandle } from "@/lib/security/handles";

export interface OgQuery {
  chesscomUsername: string;
  lichessUsername: string;
}

export function parseOgQuery(params: {
  get(name: string): string | null;
}): OgQuery | null {
  const chesscom = parsePlatformHandle(params.get("chesscom") ?? "");
  const lichess = parsePlatformHandle(params.get("lichess") ?? "");
  if (chesscom === null || lichess === null) return null;
  return {
    chesscomUsername: chesscom,
    lichessUsername: lichess,
  };
}

export function firstSearchParam(
  value: string | string[] | undefined,
): string {
  if (Array.isArray(value)) return value[0]?.trim() ?? "";
  return value?.trim() ?? "";
}

export function buildOgImagePath(query: OgQuery): string {
  const params = new URLSearchParams();
  if (query.chesscomUsername) params.set("chesscom", query.chesscomUsername);
  if (query.lichessUsername) params.set("lichess", query.lichessUsername);
  const encoded = params.toString();
  return encoded ? `/og?${encoded}` : "/og";
}

export function possessiveName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "this player";
  return `${trimmed}'s`;
}
