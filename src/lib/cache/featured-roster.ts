export type FeaturedPlatformFilter = "all" | "chesscom" | "lichess";
export type FeaturedRatingTierFilter = "all" | "2200+" | "1600-2199" | "<1600";

export interface FeaturedTwinItem {
  id: string;
  label: string;
  titleBadge: "GM" | "IM" | "WGM" | "FM" | "NM" | "CLUB";
  pieceGlyph: string;
  targetElo: number;
  eloHint: string;
  platform: "chesscom" | "lichess";
  platformLabel: "Chess.com" | "Lichess";
  chesscomUsername: string;
  lichessUsername: string;
  tagline: string;
  gameCount?: number;
  playCount?: number;
  featuredRank: number;
}

export interface FeaturedRosterSeedEntry {
  featuredRank: number;
  label: string;
  titleBadge: "GM" | "IM" | "WGM" | "FM" | "NM" | "CLUB";
  pieceGlyph: string;
  platform: "chesscom" | "lichess";
  chesscomUsername: string;
  lichessUsername: string;
  tagline: string;
  fallbackElo: number;
}

/**
 * Curated featured roster for `pnpm seed:featured`.
 * Spans Super-GMs, creators, titled players, and approachable club-level twins.
 */
export const CURATED_FEATURED_ROSTER: ReadonlyArray<FeaturedRosterSeedEntry> = [
  { featuredRank: 1, label: "Hikaru", titleBadge: "GM", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "Hikaru", lichessUsername: "", tagline: "Super-GM speed chess & razor-sharp tactical instincts", fallbackElo: 2600 },
  { featuredRank: 2, label: "GothamChess", titleBadge: "IM", pieceGlyph: "♜", platform: "chesscom", chesscomUsername: "GothamChess", lichessUsername: "", tagline: "Caro-Kann, Vienna attacks & practical club traps", fallbackElo: 2600 },
  { featuredRank: 3, label: "EricRosen", titleBadge: "IM", pieceGlyph: "♝", platform: "lichess", chesscomUsername: "", lichessUsername: "EricRosen", tagline: "Stafford Gambits, calm London lines & tricky endgames", fallbackElo: 2570 },
  { featuredRank: 4, label: "thibault", titleBadge: "CLUB", pieceGlyph: "♔", platform: "lichess", chesscomUsername: "", lichessUsername: "thibault", tagline: "Lichess creator — crisp club-level blitz sparring", fallbackElo: 1730 },
  { featuredRank: 5, label: "MagnusCarlsen", titleBadge: "GM", pieceGlyph: "♔", platform: "chesscom", chesscomUsername: "MagnusCarlsen", lichessUsername: "", tagline: "Relentless universal play & endgame squeezing", fallbackElo: 2600 },
  { featuredRank: 6, label: "DrNykterstein", titleBadge: "GM", pieceGlyph: "♛", platform: "lichess", chesscomUsername: "", lichessUsername: "DrNykterstein", tagline: "Magnus on Lichess — creative blitz & offbeat openings", fallbackElo: 2600 },
  { featuredRank: 7, label: "DanielNaroditsky", titleBadge: "GM", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "DanielNaroditsky", lichessUsername: "", tagline: "Hyper-sharp blitz intuition & classical technique", fallbackElo: 2600 },
  { featuredRank: 8, label: "Firouzja2003", titleBadge: "GM", pieceGlyph: "♛", platform: "chesscom", chesscomUsername: "Firouzja2003", lichessUsername: "", tagline: "Explosive attacking calculations & fearless sacrifices", fallbackElo: 2600 },
  { featuredRank: 9, label: "nihalsarin", titleBadge: "GM", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "nihalsarin", lichessUsername: "", tagline: "Ultra-fast defensive genius & bullet reflexes", fallbackElo: 2600 },
  { featuredRank: 10, label: "FabianoCaruana", titleBadge: "GM", pieceGlyph: "♜", platform: "chesscom", chesscomUsername: "FabianoCaruana", lichessUsername: "", tagline: "Deep opening preparation & concrete calculation", fallbackElo: 2600 },
  { featuredRank: 11, label: "HansOnTwitch", titleBadge: "GM", pieceGlyph: "♜", platform: "chesscom", chesscomUsername: "HansOnTwitch", lichessUsername: "", tagline: "Combative double-edged middlegames", fallbackElo: 2600 },
  { featuredRank: 12, label: "GMWSO", titleBadge: "GM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "GMWSO", lichessUsername: "", tagline: "Wesley So — rock-solid positional mastery", fallbackElo: 2600 },
  { featuredRank: 13, label: "Duhless", titleBadge: "GM", pieceGlyph: "♛", platform: "chesscom", chesscomUsername: "Duhless", lichessUsername: "", tagline: "Daniil Dubov — wildly creative sacrificial chess", fallbackElo: 2600 },
  { featuredRank: 14, label: "lachesisQ", titleBadge: "GM", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "lachesisQ", lichessUsername: "", tagline: "Ian Nepomniachtchi — lightning-fast attacking flair", fallbackElo: 2600 },
  { featuredRank: 15, label: "Jospem", titleBadge: "GM", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "Jospem", lichessUsername: "", tagline: "Online blitz powerhouse with relentless initiative", fallbackElo: 2600 },
  { featuredRank: 16, label: "Oleksandr_Bortnyk", titleBadge: "GM", pieceGlyph: "♛", platform: "chesscom", chesscomUsername: "Oleksandr_Bortnyk", lichessUsername: "", tagline: "Hyper-aggressive blitz specialist & endgame wizard", fallbackElo: 2600 },
  { featuredRank: 17, label: "LyonBeast", titleBadge: "GM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "LyonBeast", lichessUsername: "", tagline: "MVL — Najdorf & Grunfeld tactical fireworks", fallbackElo: 2600 },
  { featuredRank: 18, label: "AnishGiri", titleBadge: "GM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "AnishGiri", lichessUsername: "", tagline: "Precision theoretical openings & steel defense", fallbackElo: 2600 },
  { featuredRank: 19, label: "GukeshDommaraju", titleBadge: "GM", pieceGlyph: "♔", platform: "chesscom", chesscomUsername: "GukeshDommaraju", lichessUsername: "", tagline: "World Champion — fearless deep calculation", fallbackElo: 2600 },
  { featuredRank: 20, label: "rpragchess", titleBadge: "GM", pieceGlyph: "♜", platform: "chesscom", chesscomUsername: "rpragchess", lichessUsername: "", tagline: "Praggnanandhaa — sharp opening weapons & grit", fallbackElo: 2600 },
  { featuredRank: 21, label: "ArjunErigaisi", titleBadge: "GM", pieceGlyph: "♛", platform: "chesscom", chesscomUsername: "ArjunErigaisi", lichessUsername: "", tagline: "Relentless attacking pressure from move one", fallbackElo: 2600 },
  { featuredRank: 22, label: "ViditChess", titleBadge: "GM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "ViditChess", lichessUsername: "", tagline: "Balanced classical intuition & clean tactics", fallbackElo: 2600 },
  { featuredRank: 23, label: "BogdanDeac", titleBadge: "GM", pieceGlyph: "♜", platform: "chesscom", chesscomUsername: "BogdanDeac", lichessUsername: "", tagline: "Clean positional control & fast conversion", fallbackElo: 2600 },
  { featuredRank: 24, label: "VladimirKramnik", titleBadge: "GM", pieceGlyph: "♔", platform: "chesscom", chesscomUsername: "VladimirKramnik", lichessUsername: "", tagline: "Classical strategic structure & Berlin endgames", fallbackElo: 2600 },
  { featuredRank: 25, label: "penguingm1", titleBadge: "GM", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "penguingm1", lichessUsername: "", tagline: "Andrew Tang — ultra-speed intuition & chaos", fallbackElo: 2600 },
  { featuredRank: 26, label: "penguingim1", titleBadge: "GM", pieceGlyph: "♞", platform: "lichess", chesscomUsername: "", lichessUsername: "penguingim1", tagline: "Andrew Tang on Lichess — hyperbullet & blitz", fallbackElo: 2600 },
  { featuredRank: 27, label: "RebeccaHarris", titleBadge: "GM", pieceGlyph: "♛", platform: "lichess", chesscomUsername: "", lichessUsername: "RebeccaHarris", tagline: "Daniel Naroditsky on Lichess — sharp speed chess", fallbackElo: 2600 },
  { featuredRank: 28, label: "Zhigalko_Sergei", titleBadge: "GM", pieceGlyph: "♜", platform: "lichess", chesscomUsername: "", lichessUsername: "Zhigalko_Sergei", tagline: "Lichess blitz legend with relentless speed", fallbackElo: 2600 },
  { featuredRank: 29, label: "Fins", titleBadge: "IM", pieceGlyph: "♝", platform: "lichess", chesscomUsername: "", lichessUsername: "Fins", tagline: "John Bartholomew — solid Scandinavian & fundamentals", fallbackElo: 2550 },
  { featuredRank: 30, label: "ChessNetwork", titleBadge: "NM", pieceGlyph: "♜", platform: "lichess", chesscomUsername: "", lichessUsername: "ChessNetwork", tagline: "Jerry — instructive blitz & calm calculation", fallbackElo: 2450 },
  { featuredRank: 31, label: "Chessbrah", titleBadge: "GM", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "chessbrah", lichessUsername: "", tagline: "Eric Hansen — energetic blitz & building habits", fallbackElo: 2600 },
  { featuredRank: 32, label: "Anna Rudolf", titleBadge: "IM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "anna_chess", lichessUsername: "", tagline: "IM Anna Rudolf — sharp tactical lines & classic intuition", fallbackElo: 2400 },
  { featuredRank: 33, label: "GingerGM", titleBadge: "GM", pieceGlyph: "♛", platform: "chesscom", chesscomUsername: "Ginger_GM", lichessUsername: "", tagline: "Simon Williams — Harry the h-pawn & Dutch attacks", fallbackElo: 2550 },
  { featuredRank: 34, label: "Witty Alien", titleBadge: "FM", pieceGlyph: "♜", platform: "chesscom", chesscomUsername: "Witty_Alien", lichessUsername: "", tagline: "Alien Gambit chaos & relentless king hunts", fallbackElo: 2450 },
  { featuredRank: 35, label: "Alexandra Botez", titleBadge: "FM", pieceGlyph: "♛", platform: "chesscom", chesscomUsername: "AlexandraBotez", lichessUsername: "", tagline: "Aggressive creator blitz & fearless queen sacrifices", fallbackElo: 2150 },
  { featuredRank: 36, label: "Andrea Botez", titleBadge: "CLUB", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "Botezispretty", lichessUsername: "", tagline: "Fast, scrappy club blitz full of surprises", fallbackElo: 1850 },
  { featuredRank: 37, label: "Anna Cramling", titleBadge: "FM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "AnnaCramling", lichessUsername: "", tagline: "The Cow opening & fearless creative lines", fallbackElo: 2200 },
  { featuredRank: 38, label: "Nemo", titleBadge: "WGM", pieceGlyph: "♛", platform: "chesscom", chesscomUsername: "nemsko", lichessUsername: "", tagline: "WGM Qiyu Zhou — sharp middlegames & tactical pressure", fallbackElo: 2350 },
  { featuredRank: 39, label: "Dina Belenkaya", titleBadge: "WGM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "DinaBelenkaya", lichessUsername: "", tagline: "Solid classical structures & clean endgames", fallbackElo: 2350 },
  { featuredRank: 40, label: "Pia Cramling", titleBadge: "GM", pieceGlyph: "♔", platform: "chesscom", chesscomUsername: "PiaCramling", lichessUsername: "", tagline: "Timeless grandmaster technique & patience", fallbackElo: 2500 },
  { featuredRank: 41, label: "agadmator", titleBadge: "CLUB", pieceGlyph: "♜", platform: "lichess", chesscomUsername: "", lichessUsername: "agadmator", tagline: "Captures, captures — solid 2000-level club sparring", fallbackElo: 2050 },
  { featuredRank: 42, label: "MarcEsserman", titleBadge: "IM", pieceGlyph: "♛", platform: "lichess", chesscomUsername: "", lichessUsername: "MarcEsserman", tagline: "Smith-Morra Gambit mayhem & romantic attacks", fallbackElo: 2550 },
  { featuredRank: 43, label: "opok", titleBadge: "GM", pieceGlyph: "♞", platform: "lichess", chesscomUsername: "", lichessUsername: "opok", tagline: "Inventive Lichess blitz & rapid sparring", fallbackElo: 2450 },
  { featuredRank: 44, label: "ChessNetwork", titleBadge: "NM", pieceGlyph: "♝", platform: "chesscom", chesscomUsername: "chessnetwork", lichessUsername: "", tagline: "Disciplined positional play & clean conversion", fallbackElo: 2400 },
  { featuredRank: 45, label: "Tyler1", titleBadge: "CLUB", pieceGlyph: "♔", platform: "chesscom", chesscomUsername: "BIG_TONKA_T", lichessUsername: "", tagline: "The Cow opening grinder — relentless 1900 rapid energy", fallbackElo: 1900 },
  { featuredRank: 46, label: "Samay Raina", titleBadge: "CLUB", pieceGlyph: "♞", platform: "chesscom", chesscomUsername: "SamayRaina", lichessUsername: "", tagline: "Entertaining club-level blitz & tactical swings", fallbackElo: 1650 },
  { featuredRank: 47, label: "Ludwig", titleBadge: "CLUB", pieceGlyph: "♙", platform: "chesscom", chesscomUsername: "Lud-Skywalker", lichessUsername: "", tagline: "Approachable intermediate sparring partner", fallbackElo: 1400 },
  { featuredRank: 48, label: "xQc", titleBadge: "CLUB", pieceGlyph: "♙", platform: "chesscom", chesscomUsername: "xQc", lichessUsername: "", tagline: "Chaotic beginner-intermediate speed chess", fallbackElo: 1200 },
  { featuredRank: 49, label: "benfinegold", titleBadge: "GM", pieceGlyph: "♜", platform: "chesscom", chesscomUsername: "benfinegold", lichessUsername: "", tagline: "Never play f6 — classic principled chess", fallbackElo: 2500 },
  { featuredRank: 50, label: "anonthedev", titleBadge: "CLUB", pieceGlyph: "♙", platform: "chesscom", chesscomUsername: "anonthedev", lichessUsername: "", tagline: "EloTwin creator — beginner-friendly sparring twin", fallbackElo: 900 },
  { featuredRank: 51, label: "archiexzzz", titleBadge: "CLUB", pieceGlyph: "♙", platform: "chesscom", chesscomUsername: "archiexzzz", lichessUsername: "", tagline: "Club rapid around 1800 from a long public Chess.com history", fallbackElo: 1801 },
];

export function matchesRatingTier(
  elo: number,
  tier: FeaturedRatingTierFilter,
): boolean {
  switch (tier) {
    case "all":
      return true;
    case "2200+":
      return elo >= 2200;
    case "1600-2199":
      return elo >= 1600 && elo < 2200;
    case "<1600":
      return elo < 1600;
  }
}

export function filterFeaturedTwins(
  items: ReadonlyArray<FeaturedTwinItem>,
  filters: {
    query: string;
    platform: FeaturedPlatformFilter;
    ratingTier: FeaturedRatingTierFilter;
  },
): FeaturedTwinItem[] {
  const q = filters.query.trim().toLowerCase();
  return items.filter((item) => {
    if (filters.platform !== "all" && item.platform !== filters.platform) {
      return false;
    }
    if (!matchesRatingTier(item.targetElo, filters.ratingTier)) {
      return false;
    }
    if (q) {
      const haystack = [
        item.label,
        item.chesscomUsername,
        item.lichessUsername,
        item.tagline,
        item.titleBadge,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}
