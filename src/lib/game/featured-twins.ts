import { buildPlayUrl } from "./rules";

export interface FeaturedTwinPreset {
  id: string;
  label: string;
  titleBadge: "GM" | "IM" | "CLUB";
  pieceGlyph: string;
  eloHint: string;
  platform: "chesscom" | "lichess";
  platformLabel: "Chess.com" | "Lichess";
  chesscomUsername: string;
  lichessUsername: string;
  tagline: string;
}

export const FEATURED_TWINS: ReadonlyArray<FeaturedTwinPreset> = [
  {
    id: "chesscom:hikaru",
    label: "Hikaru",
    titleBadge: "GM",
    pieceGlyph: "♞",
    eloHint: "2600+",
    platform: "chesscom",
    platformLabel: "Chess.com",
    chesscomUsername: "Hikaru",
    lichessUsername: "",
    tagline: "Super-GM speed chess & razor-sharp tactical instincts",
  },
  {
    id: "chesscom:gothamchess",
    label: "GothamChess",
    titleBadge: "IM",
    pieceGlyph: "♜",
    eloHint: "2600",
    platform: "chesscom",
    platformLabel: "Chess.com",
    chesscomUsername: "GothamChess",
    lichessUsername: "",
    tagline: "Caro-Kann, Vienna attacks & practical club traps",
  },
  {
    id: "lichess:ericrosen",
    label: "EricRosen",
    titleBadge: "IM",
    pieceGlyph: "♝",
    eloHint: "2570",
    platform: "lichess",
    platformLabel: "Lichess",
    chesscomUsername: "",
    lichessUsername: "EricRosen",
    tagline: "Stafford Gambits, calm London lines & tricky endgames",
  },
  {
    id: "lichess:thibault",
    label: "thibault",
    titleBadge: "CLUB",
    pieceGlyph: "♔",
    eloHint: "1730",
    platform: "lichess",
    platformLabel: "Lichess",
    chesscomUsername: "",
    lichessUsername: "thibault",
    tagline: "Lichess creator — crisp club-level blitz sparring",
  },
];

export function featuredTwinHref(preset: FeaturedTwinPreset): string {
  return buildPlayUrl(preset.chesscomUsername, preset.lichessUsername);
}
