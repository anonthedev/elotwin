import { CURATED_FEATURED_ROSTER } from "@/lib/cache/featured-roster";
import { buildChesscomHeaders } from "@/lib/ingestion/chesscom";
import type { OgQuery } from "./query";

const FETCH_TIMEOUT_MS = 4_000;
const MIN_RATING_GAMES = 30;
const ALLOWED_AVATAR_HOSTS = new Set([
  "images.chesscomfiles.com",
  "images.chess.com",
  "www.chess.com",
  "lichess.org",
  "www.lichess.org",
]);

export interface OgPlayerCard {
  platform: "chesscom" | "lichess";
  platformLabel: "Chess.com" | "Lichess";
  username: string;
  displayName: string;
  title: string | null;
  tagline: string;
  rating: number | null;
  ratingLabel: string | null;
  avatarDataUrl: string | null;
  initial: string;
}

export interface OgPlayerLookupOptions {
  fetchImpl?: typeof fetch;
}

interface RatingCandidate {
  rating: number;
  label: string;
  games: number;
}

function featuredMatch(query: OgQuery) {
  const chesscom = query.chesscomUsername.toLowerCase();
  const lichess = query.lichessUsername.toLowerCase();
  return CURATED_FEATURED_ROSTER.find((entry) => {
    if (chesscom && entry.chesscomUsername.toLowerCase() === chesscom) {
      return true;
    }
    if (lichess && entry.lichessUsername.toLowerCase() === lichess) {
      return true;
    }
    return false;
  });
}

function pickMostPlayed(candidates: RatingCandidate[]): RatingCandidate | null {
  const eligible = candidates.filter((item) => item.games >= MIN_RATING_GAMES);
  if (eligible.length === 0) return null;
  return eligible.reduce((best, item) =>
    item.games > best.games ? item : best,
  );
}

function chesscomGames(pool: unknown): number {
  if (!pool || typeof pool !== "object") return 0;
  const record = (pool as { record?: Record<string, unknown> }).record;
  if (!record) return 0;
  return (
    Number(record.win ?? 0) + Number(record.loss ?? 0) + Number(record.draw ?? 0)
  );
}

function chesscomRating(stats: Record<string, unknown>): RatingCandidate | null {
  const pools: Array<[string, string]> = [
    ["chess_blitz", "Blitz"],
    ["chess_rapid", "Rapid"],
    ["chess_bullet", "Bullet"],
  ];
  const candidates: RatingCandidate[] = [];
  for (const [key, label] of pools) {
    const pool = stats[key];
    if (!pool || typeof pool !== "object") continue;
    const rating = (pool as { last?: { rating?: unknown } }).last?.rating;
    const games = chesscomGames(pool);
    if (typeof rating === "number" && Number.isFinite(rating) && games > 0) {
      candidates.push({ rating, label, games });
    }
  }
  return pickMostPlayed(candidates);
}

function lichessRating(user: Record<string, unknown>): RatingCandidate | null {
  const perfs = user.perfs;
  if (!perfs || typeof perfs !== "object") return null;
  const pools: Array<[string, string]> = [
    ["blitz", "Blitz"],
    ["rapid", "Rapid"],
    ["bullet", "Bullet"],
  ];
  const candidates: RatingCandidate[] = [];
  for (const [key, label] of pools) {
    const pool = (perfs as Record<string, unknown>)[key];
    if (!pool || typeof pool !== "object") continue;
    const rating = (pool as { rating?: unknown }).rating;
    const games = Number((pool as { games?: unknown }).games ?? 0);
    const rd = Number((pool as { rd?: unknown }).rd ?? 999);
    if (
      typeof rating === "number" &&
      Number.isFinite(rating) &&
      games >= MIN_RATING_GAMES &&
      rd < 200
    ) {
      candidates.push({ rating, label, games });
    }
  }
  return pickMostPlayed(candidates);
}

async function fetchJson(
  url: string,
  fetchImpl: typeof fetch,
  headers: Record<string, string>,
): Promise<Record<string, unknown> | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      headers,
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const data: unknown = await response.json();
    if (!data || typeof data !== "object") return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function avatarHostAllowed(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && ALLOWED_AVATAR_HOSTS.has(parsed.host);
  } catch {
    return false;
  }
}

async function fetchAvatarDataUrl(
  url: string,
  fetchImpl: typeof fetch,
): Promise<string | null> {
  if (!avatarHostAllowed(url)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) return null;
    const contentType = response.headers.get("content-type") ?? "image/jpeg";
    if (!contentType.startsWith("image/")) return null;
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength === 0 || buffer.byteLength > 1_500_000) return null;
    return `data:${contentType};base64,${buffer.toString("base64")}`;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function initialFor(name: string): string {
  const letter = name.trim().charAt(0);
  return letter ? letter.toUpperCase() : "?";
}

export async function resolveOgPlayer(
  query: OgQuery,
  options: OgPlayerLookupOptions = {},
): Promise<OgPlayerCard | null> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const featured = featuredMatch(query);
  const platform: "chesscom" | "lichess" | null = query.chesscomUsername
    ? "chesscom"
    : query.lichessUsername
      ? "lichess"
      : null;
  if (!platform) return null;

  const username =
    platform === "chesscom" ? query.chesscomUsername : query.lichessUsername;
  const fallbackName = featured?.label || username;
  const fallbackTitle =
    featured && featured.titleBadge !== "CLUB" ? featured.titleBadge : null;
  const fallbackTagline =
    featured?.tagline ??
    "Spar against an AI twin modeled on their openings, rating, and style.";
  const fallbackRating = featured?.fallbackElo ?? null;

  let displayName = fallbackName;
  let title: string | null = fallbackTitle;
  let rating = fallbackRating;
  let ratingLabel = fallbackRating ? "Twin Elo" : null;
  let avatarDataUrl: string | null = null;

  if (platform === "chesscom") {
    const headers = buildChesscomHeaders();
    const [profile, stats] = await Promise.all([
      fetchJson(
        `https://api.chess.com/pub/player/${encodeURIComponent(username)}`,
        fetchImpl,
        headers,
      ),
      fetchJson(
        `https://api.chess.com/pub/player/${encodeURIComponent(username)}/stats`,
        fetchImpl,
        headers,
      ),
    ]);
    if (typeof profile?.name === "string" && profile.name.trim()) {
      displayName = profile.name.trim();
    }
    if (typeof profile?.title === "string" && profile.title.trim()) {
      title = profile.title.trim();
    }
    const live = stats ? chesscomRating(stats) : null;
    if (live) {
      rating = live.rating;
      ratingLabel = live.label;
    }
    if (typeof profile?.avatar === "string") {
      avatarDataUrl = await fetchAvatarDataUrl(profile.avatar, fetchImpl);
    }
  } else {
    const user = await fetchJson(
      `https://lichess.org/api/user/${encodeURIComponent(username)}`,
      fetchImpl,
      { Accept: "application/json" },
    );
    if (typeof user?.title === "string" && user.title.trim()) {
      title = user.title.trim();
    }
    const live = user ? lichessRating(user) : null;
    if (live) {
      rating = live.rating;
      ratingLabel = live.label;
    }
    const avatar = (user?.profile as { avatar?: unknown } | undefined)?.avatar;
    if (typeof avatar === "string") {
      avatarDataUrl = await fetchAvatarDataUrl(avatar, fetchImpl);
    }
  }

  return {
    platform,
    platformLabel: platform === "chesscom" ? "Chess.com" : "Lichess",
    username,
    displayName,
    title,
    tagline: fallbackTagline,
    rating,
    ratingLabel,
    avatarDataUrl,
    initial: initialFor(displayName || username),
  };
}
