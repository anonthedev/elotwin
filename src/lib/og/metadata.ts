import type { Metadata } from "next";
import { CURATED_FEATURED_ROSTER } from "@/lib/cache/featured-roster";
import {
  buildOgImagePath,
  firstSearchParam,
  parseOgQuery,
  possessiveName,
  type OgQuery,
} from "./query";

const SITE_TITLE = "EloTwin — Play Any Chess Player's AI Twin";
const SITE_DESCRIPTION =
  "Play against an AI chess twin modeled on any Lichess or Chess.com player's real openings, Elo, and playing style.";

function ogImage(path: string, alt: string) {
  return {
    url: path,
    width: 1200,
    height: 630,
    alt,
    type: "image/jpeg",
  };
}

export function siteOgMetadata(): Metadata {
  return {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    openGraph: {
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      type: "website",
      siteName: "EloTwin",
      images: [ogImage("/og", "Play anyone's chess twin on EloTwin")],
    },
    twitter: {
      card: "summary_large_image",
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      images: ["/og"],
    },
  };
}

function featuredLabel(query: OgQuery): string | null {
  const chesscom = query.chesscomUsername.toLowerCase();
  const lichess = query.lichessUsername.toLowerCase();
  const match = CURATED_FEATURED_ROSTER.find((entry) => {
    if (chesscom && entry.chesscomUsername.toLowerCase() === chesscom) {
      return true;
    }
    if (lichess && entry.lichessUsername.toLowerCase() === lichess) {
      return true;
    }
    return false;
  });
  return match?.label ?? null;
}

export function twinOgMetadata(input: {
  chesscom?: string | string[];
  lichess?: string | string[];
  path: "/play" | "/prep";
}): Metadata {
  const query = parseOgQuery({
    get(name) {
      if (name === "chesscom") return firstSearchParam(input.chesscom);
      if (name === "lichess") return firstSearchParam(input.lichess);
      return null;
    },
  });

  if (!query || (!query.chesscomUsername && !query.lichessUsername)) {
    return siteOgMetadata();
  }

  const displayName =
    featuredLabel(query) || query.chesscomUsername || query.lichessUsername;
  const title = `Play ${possessiveName(displayName)} AI twin — EloTwin`;
  const description = `Spar against an AI twin modeled on ${displayName}'s openings, rating, and playing style.`;
  const imagePath = buildOgImagePath(query);
  const pageParams = new URLSearchParams();
  if (query.chesscomUsername) pageParams.set("chesscom", query.chesscomUsername);
  if (query.lichessUsername) pageParams.set("lichess", query.lichessUsername);

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      siteName: "EloTwin",
      url: `${input.path}?${pageParams.toString()}`,
      images: [ogImage(imagePath, title)],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [imagePath],
    },
  };
}
