import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { resolveLegalMoveFromUci, toFen4 } from "@/lib/persona/position";

export interface EcoEntry {
  eco: string;
  name: string;
}

export interface DetectedOpening {
  eco: string;
  name: string;
  ply: number;
}

export interface BundledEcoLine {
  eco: string;
  name: string;
  uci: readonly string[];
}

/**
 * Curated A00–E99 lines. Each UCI sequence is the canonical move order for
 * that ECO name; the fen4 index is built by replaying these moves.
 */
export const BUNDLED_ECO_LINES: readonly BundledEcoLine[] = [
  { eco: "A00", name: "Amar Opening", uci: ["g1h3"] },
  { eco: "A00", name: "Barnes Opening", uci: ["f2f3"] },
  { eco: "A00", name: "Clemenz Opening", uci: ["h2h3"] },
  { eco: "A00", name: "Grob Opening", uci: ["g2g4"] },
  { eco: "A00", name: "Kádas Opening", uci: ["h2h4"] },
  { eco: "A00", name: "Mieses Opening", uci: ["d2d3"] },
  { eco: "A00", name: "Polish Opening", uci: ["b2b4"] },
  { eco: "A00", name: "Saragossa Opening", uci: ["c2c3"] },
  { eco: "A00", name: "Van't Kruijs Opening", uci: ["e2e3"] },
  { eco: "A00", name: "Ware Opening", uci: ["a2a4"] },
  { eco: "A00", name: "Polish Opening: Outflank Variation", uci: ["b2b4","c7c6"] },
  { eco: "A00", name: "Polish Opening: Bugayev Attack", uci: ["b2b4","e7e5","a2a3"] },
  { eco: "A00", name: "Polish Opening: Baltic Defense", uci: ["b2b4","d7d5","c1b2","c8f5"] },
  { eco: "A00", name: "Polish Opening: German Defense", uci: ["b2b4","d7d5","c1b2","d8d6"] },
  { eco: "A01", name: "Nimzo-Larsen Attack", uci: ["b2b3"] },
  { eco: "A01", name: "Nimzo-Larsen Attack: Classical Variation", uci: ["b2b3","d7d5"] },
  { eco: "A01", name: "Nimzo-Larsen Attack: English Variation", uci: ["b2b3","c7c5"] },
  { eco: "A02", name: "Bird Opening", uci: ["f2f4"] },
  { eco: "A02", name: "Bird Opening: From's Gambit", uci: ["f2f4","e7e5"] },
  { eco: "A03", name: "Bird Opening: Dutch Variation", uci: ["f2f4","d7d5"] },
  { eco: "A03", name: "Bird Opening: Sturm Gambit", uci: ["f2f4","d7d5","c2c4"] },
  { eco: "A04", name: "Zukertort Opening", uci: ["g1f3"] },
  { eco: "A05", name: "Zukertort Opening", uci: ["g1f3","g8f6"] },
  { eco: "A05", name: "King's Indian Attack", uci: ["g1f3","g8f6","g2g3","d7d5"] },
  { eco: "A06", name: "Nimzo-Larsen Attack: Classical Variation", uci: ["g1f3","d7d5","b2b3"] },
  { eco: "A07", name: "King's Indian Attack", uci: ["g1f3","d7d5","g2g3"] },
  { eco: "A09", name: "Réti Opening", uci: ["g1f3","d7d5","c2c4"] },
  { eco: "A09", name: "Réti Opening: Advance Variation", uci: ["g1f3","d7d5","c2c4","d5d4"] },
  { eco: "A09", name: "Réti Opening: Réti Accepted", uci: ["g1f3","d7d5","c2c4","d5c4"] },
  { eco: "A09", name: "Réti Opening: Reversed Blumenfeld Gambit", uci: ["g1f3","d7d5","c2c4","d5d4","e2e3","c7c5","b2b4"] },
  { eco: "A10", name: "English Opening", uci: ["c2c4"] },
  { eco: "A10", name: "English Opening: Anglo-Dutch Defense", uci: ["c2c4","f7f5"] },
  { eco: "A10", name: "English Opening: Anglo-Scandinavian Defense", uci: ["c2c4","d7d5"] },
  { eco: "A11", name: "English Opening: Caro-Kann Defensive System", uci: ["c2c4","c7c6"] },
  { eco: "A13", name: "English Opening: Agincourt Defense", uci: ["c2c4","e7e6"] },
  { eco: "A13", name: "English Opening: Agincourt Defense", uci: ["c2c4","e7e6","g1f3"] },
  { eco: "A13", name: "English Opening: Neo-Catalan", uci: ["c2c4","e7e6","g1f3","d7d5","g2g3","g8f6"] },
  { eco: "A15", name: "English Opening: Anglo-Indian Defense", uci: ["c2c4","g8f6"] },
  { eco: "A17", name: "English Opening: Anglo-Indian Defense", uci: ["c2c4","g8f6","b1c3","d7d5","c4d5","f6d5","g1f3","c7c5","e2e3","e7e6"] },
  { eco: "A18", name: "English Opening: Mikenas-Carls Variation", uci: ["c2c4","e7e6","b1c3","g8f6","e2e4"] },
  { eco: "A18", name: "English Opening: Mikenas-Carls Variation", uci: ["c2c4","e7e6","b1c3","g8f6","e2e4","b8c6"] },
  { eco: "A20", name: "English Opening: King's English Variation", uci: ["c2c4","e7e5"] },
  { eco: "A21", name: "English Opening: King's English Variation, Reversed Sicilian", uci: ["c2c4","e7e5","b1c3"] },
  { eco: "A21", name: "English Opening: King's English Variation", uci: ["c2c4","e7e5","b1c3","d7d6","g1f3"] },
  { eco: "A22", name: "English Opening: King's English Variation, Two Knights Variation", uci: ["c2c4","e7e5","b1c3","g8f6"] },
  { eco: "A25", name: "English Opening: King's English Variation, Reversed Closed Sicilian", uci: ["c2c4","e7e5","b1c3","b8c6"] },
  { eco: "A25", name: "English Opening: King's English Variation, Reversed Closed Sicilian", uci: ["c2c4","e7e5","g2g3","g8f6","f1g2","b8c6","b1c3","f8b4","c3d5"] },
  { eco: "A27", name: "English Opening: King's English Variation, Three Knights System", uci: ["c2c4","e7e5","b1c3","b8c6","g1f3"] },
  { eco: "A28", name: "English Opening: King's English Variation, Four Knights Variation", uci: ["c2c4","e7e5","b1c3","g8f6","g1f3","b8c6"] },
  { eco: "A30", name: "English Opening: Symmetrical Variation", uci: ["c2c4","c7c5"] },
  { eco: "A30", name: "English Opening: Symmetrical Variation", uci: ["c2c4","c7c5","g1f3"] },
  { eco: "A35", name: "English Opening: Symmetrical Variation, Four Knights Variation", uci: ["c2c4","c7c5","g1f3","g8f6","b1c3","b8c6"] },
  { eco: "A36", name: "English Opening: Symmetrical Variation, Botvinnik System", uci: ["c2c4","c7c5","e2e4","b8c6","b1c3","g7g6","g2g3","f8g7","f1g2"] },
  { eco: "A40", name: "Queen's Pawn Game", uci: ["d2d4"] },
  { eco: "A40", name: "English Defense", uci: ["d2d4","b7b6"] },
  { eco: "A40", name: "Englund Gambit", uci: ["d2d4","e7e5"] },
  { eco: "A40", name: "English Defense", uci: ["d2d4","e7e6","c2c4","b7b6"] },
  { eco: "A41", name: "Queen's Pawn Game", uci: ["d2d4","d7d6"] },
  { eco: "A41", name: "Old Indian Defense", uci: ["d2d4","d7d6","c2c4"] },
  { eco: "A43", name: "Benoni Defense: Old Benoni", uci: ["d2d4","c7c5"] },
  { eco: "A43", name: "Benoni Defense: Old Benoni", uci: ["d2d4","c7c5","d4d5"] },
  { eco: "A45", name: "Trompowsky Attack", uci: ["d2d4","g8f6","c1g5"] },
  { eco: "A46", name: "Indian Defense: London System", uci: ["d2d4","g8f6","g1f3","e7e6","c1f4"] },
  { eco: "A46", name: "Torre Attack: Classical Defense", uci: ["d2d4","g8f6","g1f3","e7e6","c1g5"] },
  { eco: "A48", name: "London System", uci: ["d2d4","g8f6","g1f3","g7g6","c1f4"] },
  { eco: "A48", name: "London System", uci: ["d2d4","g8f6","g1f3","g7g6","c1f4","f8g7","e2e3"] },
  { eco: "A51", name: "Indian Defense: Budapest Gambit", uci: ["d2d4","g8f6","c2c4","e7e5"] },
  { eco: "A53", name: "Old Indian Defense", uci: ["d2d4","g8f6","c2c4","d7d6"] },
  { eco: "A54", name: "Old Indian Defense: Two Knights Variation", uci: ["d2d4","g8f6","c2c4","d7d6","b1c3","e7e5","g1f3"] },
  { eco: "A54", name: "Old Indian Defense: Duz-Khotimirsky Variation", uci: ["d2d4","g8f6","c2c4","d7d6","b1c3","e7e5","e2e3","b8d7","f1d3"] },
  { eco: "A55", name: "Old Indian Defense: Normal Variation", uci: ["d2d4","g8f6","c2c4","d7d6","b1c3","b8d7","e2e4","e7e5","g1f3"] },
  { eco: "A56", name: "Benoni Defense", uci: ["d2d4","g8f6","c2c4","c7c5"] },
  { eco: "A56", name: "Benoni Defense: Czech Benoni Defense", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","e7e5"] },
  { eco: "A57", name: "Benko Gambit", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","b7b5"] },
  { eco: "A57", name: "Benko Gambit Declined: Bishop Attack", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","b7b5","c1g5"] },
  { eco: "A57", name: "Benko Gambit: Mutkin Countergambit", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","b7b5","g2g4"] },
  { eco: "A57", name: "Benko Gambit Accepted", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","b7b5","c4b5","a7a6"] },
  { eco: "A57", name: "Benko Gambit: Zaitsev System", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","b7b5","c4b5","a7a6","b1c3"] },
  { eco: "A60", name: "Benoni Defense: Modern Variation", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","e7e6"] },
  { eco: "A61", name: "Benoni Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","c7c5","d4d5","e6d5","c4d5","d7d6","b1c3","g7g6"] },
  { eco: "A61", name: "Benoni Defense: Fianchetto Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","c7c5","d4d5","e6d5","c4d5","d7d6","b1c3","g7g6","g2g3"] },
  { eco: "A68", name: "Benoni Defense: Four Pawns Attack", uci: ["d2d4","g8f6","c2c4","c7c5","d4d5","e7e6","b1c3","e6d5","c4d5","d7d6","e2e4","g7g6","f2f4","f8g7","g1f3","e8g8"] },
  { eco: "A70", name: "Benoni Defense: Classical Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","c7c5","d4d5","e6d5","c4d5","d7d6","b1c3","g7g6","e2e4"] },
  { eco: "A80", name: "Dutch Defense", uci: ["d2d4","f7f5"] },
  { eco: "A82", name: "Dutch Defense: Staunton Gambit", uci: ["d2d4","f7f5","e2e4"] },
  { eco: "A83", name: "Dutch Defense: Staunton Gambit", uci: ["d2d4","f7f5","e2e4","f5e4","b1c3","g8f6","c1g5"] },
  { eco: "A84", name: "Dutch Defense", uci: ["d2d4","f7f5","c2c4"] },
  { eco: "A84", name: "Dutch Defense: Classical Variation", uci: ["d2d4","f7f5","c2c4","e7e6"] },
  { eco: "A86", name: "Dutch Defense: Fianchetto Variation", uci: ["d2d4","f7f5","c2c4","g8f6","g2g3"] },
  { eco: "A86", name: "Dutch Defense: Leningrad Variation", uci: ["d2d4","f7f5","c2c4","g8f6","g2g3","g7g6"] },
  { eco: "A87", name: "Dutch Defense: Leningrad Variation", uci: ["d2d4","f7f5","c2c4","g8f6","g2g3","g7g6","f1g2","f8g7","g1f3"] },
  { eco: "A90", name: "Dutch Defense: Classical Variation", uci: ["d2d4","f7f5","c2c4","g8f6","g2g3","e7e6","f1g2"] },
  { eco: "A92", name: "Dutch Defense: Stonewall Variation", uci: ["d2d4","f7f5","c2c4","g8f6","g2g3","e7e6","f1g2","f8e7","g1f3","e8g8","e1g1","d7d5"] },
  { eco: "B00", name: "King's Pawn Game", uci: ["e2e4"] },
  { eco: "B00", name: "Nimzowitsch Defense", uci: ["e2e4","b8c6"] },
  { eco: "B00", name: "Owen Defense", uci: ["e2e4","b7b6"] },
  { eco: "B00", name: "Pirc Defense", uci: ["e2e4","d7d6"] },
  { eco: "B00", name: "St. George Defense", uci: ["e2e4","a7a6"] },
  { eco: "B00", name: "Nimzowitsch Defense", uci: ["e2e4","b8c6","d2d4"] },
  { eco: "B00", name: "Pirc Defense", uci: ["e2e4","d7d6","d2d4"] },
  { eco: "B01", name: "Scandinavian Defense", uci: ["e2e4","d7d5"] },
  { eco: "B01", name: "Scandinavian Defense", uci: ["e2e4","d7d5","b2b3"] },
  { eco: "B01", name: "Scandinavian Defense: Modern Variation", uci: ["e2e4","d7d5","e4d5","g8f6"] },
  { eco: "B01", name: "Scandinavian Defense: Modern Variation", uci: ["e2e4","d7d5","e4d5","g8f6","d2d4"] },
  { eco: "B01", name: "Scandinavian Defense: Gubinsky-Melts Defense", uci: ["e2e4","d7d5","e4d5","d8d5","b1c3","d5d6"] },
  { eco: "B01", name: "Scandinavian Defense: Icelandic-Palme Gambit", uci: ["e2e4","d7d5","e4d5","g8f6","c2c4","e7e6"] },
  { eco: "B01", name: "Scandinavian Defense: Main Line", uci: ["e2e4","d7d5","e4d5","d8d5","b1c3","d5a5"] },
  { eco: "B02", name: "Alekhine Defense", uci: ["e2e4","g8f6"] },
  { eco: "B02", name: "Alekhine Defense: Scandinavian Variation", uci: ["e2e4","g8f6","b1c3","d7d5"] },
  { eco: "B02", name: "Alekhine Defense: Two Pawns Attack", uci: ["e2e4","g8f6","e4e5","f6d5","c2c4"] },
  { eco: "B03", name: "Alekhine Defense", uci: ["e2e4","g8f6","e4e5","f6d5","d2d4"] },
  { eco: "B03", name: "Alekhine Defense: Exchange Variation", uci: ["e2e4","g8f6","e4e5","f6d5","d2d4","d7d6","c2c4","d5b6","e5d6"] },
  { eco: "B03", name: "Alekhine Defense: Four Pawns Attack", uci: ["e2e4","g8f6","e4e5","f6d5","d2d4","d7d6","c2c4","d5b6","f2f4"] },
  { eco: "B04", name: "Alekhine Defense: Modern Variation", uci: ["e2e4","g8f6","e4e5","f6d5","d2d4","d7d6","g1f3"] },
  { eco: "B06", name: "Modern Defense", uci: ["e2e4","g7g6"] },
  { eco: "B06", name: "Modern Defense", uci: ["e2e4","g7g6","d2d4","f8g7"] },
  { eco: "B06", name: "Modern Defense: Standard Defense", uci: ["e2e4","g7g6","d2d4","f8g7","b1c3","d7d6"] },
  { eco: "B07", name: "Pirc Defense: Byrne Variation", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","c1g5"] },
  { eco: "B07", name: "Pirc Defense: Kholmov System", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","f1c4"] },
  { eco: "B07", name: "Pirc Defense: Sveshnikov System", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","g2g3"] },
  { eco: "B07", name: "Pirc Defense: 150 Attack", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","c1e3","c7c6","d1d2"] },
  { eco: "B07", name: "Pirc Defense: Bayonet Attack", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","f1e2","f8g7","h2h4"] },
  { eco: "B07", name: "Pirc Defense: Chinese Variation", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","f1e2","f8g7","g2g4"] },
  { eco: "B08", name: "Pirc Defense: Classical Variation", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","g1f3"] },
  { eco: "B09", name: "Pirc Defense: Austrian Attack", uci: ["e2e4","d7d6","d2d4","g8f6","b1c3","g7g6","f2f4"] },
  { eco: "B10", name: "Caro-Kann Defense", uci: ["e2e4","c7c6"] },
  { eco: "B10", name: "Caro-Kann Defense", uci: ["e2e4","c7c6","b1c3"] },
  { eco: "B10", name: "Caro-Kann Defense: Accelerated Panov Attack", uci: ["e2e4","c7c6","c2c4"] },
  { eco: "B10", name: "Caro-Kann Defense: Accelerated Panov Attack", uci: ["e2e4","c7c6","c2c4","d7d5"] },
  { eco: "B10", name: "Caro-Kann Defense: Two Knights Attack", uci: ["e2e4","c7c6","b1c3","d7d5","g1f3"] },
  { eco: "B12", name: "Caro-Kann Defense: Advance Variation", uci: ["e2e4","c7c6","d2d4","d7d5","e4e5"] },
  { eco: "B12", name: "Caro-Kann Defense: Modern Variation", uci: ["e2e4","c7c6","d2d4","d7d5","b1d2"] },
  { eco: "B13", name: "Caro-Kann Defense: Exchange Variation", uci: ["e2e4","c7c6","d2d4","d7d5","e4d5"] },
  { eco: "B13", name: "Caro-Kann Defense: Exchange Variation", uci: ["e2e4","c7c6","d2d4","d7d5","e4d5","c6d5"] },
  { eco: "B13", name: "Caro-Kann Defense: Panov Attack", uci: ["e2e4","c7c6","d2d4","d7d5","e4d5","c6d5","c2c4"] },
  { eco: "B16", name: "Caro-Kann Defense: Bronstein-Larsen Variation", uci: ["e2e4","c7c6","d2d4","d7d5","b1c3","d5e4","c3e4","g8f6","e4f6","g7f6"] },
  { eco: "B17", name: "Caro-Kann Defense: Karpov Variation", uci: ["e2e4","c7c6","d2d4","d7d5","b1d2","d5e4","d2e4","b8d7"] },
  { eco: "B18", name: "Caro-Kann Defense: Classical Variation", uci: ["e2e4","c7c6","d2d4","d7d5","b1d2","d5e4","d2e4","c8f5"] },
  { eco: "B20", name: "Sicilian Defense", uci: ["e2e4","c7c5"] },
  { eco: "B21", name: "Sicilian Defense: Smith-Morra Gambit", uci: ["e2e4","c7c5","d2d4"] },
  { eco: "B21", name: "Sicilian Defense: Smith-Morra Gambit", uci: ["e2e4","c7c5","d2d4","c5d4","c2c3"] },
  { eco: "B22", name: "Sicilian Defense: Alapin Variation", uci: ["e2e4","c7c5","c2c3"] },
  { eco: "B23", name: "Sicilian Defense: Closed", uci: ["e2e4","c7c5","b1c3"] },
  { eco: "B23", name: "Sicilian Defense: Closed", uci: ["e2e4","c7c5","b1c3","e7e6"] },
  { eco: "B23", name: "Sicilian Defense: Grand Prix Attack", uci: ["e2e4","c7c5","b1c3","b8c6","f2f4"] },
  { eco: "B27", name: "Sicilian Defense", uci: ["e2e4","c7c5","g1f3"] },
  { eco: "B27", name: "Sicilian Defense: Hyperaccelerated Dragon", uci: ["e2e4","c7c5","g1f3","g7g6"] },
  { eco: "B27", name: "Sicilian Defense: Hyperaccelerated Dragon", uci: ["e2e4","c7c5","g1f3","g7g6","d2d4"] },
  { eco: "B28", name: "Sicilian Defense: O'Kelly Variation", uci: ["e2e4","c7c5","g1f3","a7a6"] },
  { eco: "B30", name: "Sicilian Defense: Nyezhmetdinov-Rossolimo Attack", uci: ["e2e4","c7c5","g1f3","b8c6","f1b5"] },
  { eco: "B32", name: "Sicilian Defense: Accelerated Dragon", uci: ["e2e4","c7c5","g1f3","b8c6","d2d4","c5d4","f3d4","g7g6"] },
  { eco: "B32", name: "Sicilian Defense: Löwenthal Variation", uci: ["e2e4","c7c5","g1f3","b8c6","d2d4","c5d4","f3d4","e7e5"] },
  { eco: "B32", name: "Sicilian Defense: Kalashnikov Variation", uci: ["e2e4","c7c5","g1f3","b8c6","d2d4","c5d4","f3d4","e7e5","d4b5","d7d6"] },
  { eco: "B33", name: "Sicilian Defense: Lasker-Pelikan Variation", uci: ["e2e4","c7c5","g1f3","b8c6","d2d4","c5d4","f3d4","g8f6","b1c3","e7e5"] },
  { eco: "B33", name: "Sicilian Defense: Lasker-Pelikan Variation, Sveshnikov Variation", uci: ["e2e4","c7c5","g1f3","b8c6","d2d4","c5d4","f3d4","g8f6","b1c3","e7e5","d4b5","d7d6","c1g5","a7a6","b5a3","b7b5"] },
  { eco: "B41", name: "Sicilian Defense: Kan Variation", uci: ["e2e4","c7c5","g1f3","e7e6","d2d4","c5d4","f3d4","a7a6"] },
  { eco: "B44", name: "Sicilian Defense: Taimanov Variation", uci: ["e2e4","c7c5","g1f3","e7e6","d2d4","c5d4","f3d4","b8c6"] },
  { eco: "B45", name: "Sicilian Defense: Four Knights Variation", uci: ["e2e4","c7c5","g1f3","e7e6","d2d4","c5d4","f3d4","b8c6","b1c3","g8f6"] },
  { eco: "B51", name: "Sicilian Defense: Moscow Variation", uci: ["e2e4","c7c5","g1f3","d7d6","f1b5"] },
  { eco: "B56", name: "Sicilian Defense: Classical Variation", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","b8c6"] },
  { eco: "B60", name: "Sicilian Defense: Richter-Rauzer Variation", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","b8c6","c1g5"] },
  { eco: "B70", name: "Sicilian Defense: Dragon Variation", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","g7g6"] },
  { eco: "B70", name: "Sicilian Defense: Dragon Variation, Classical Variation", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","g7g6","f1e2"] },
  { eco: "B76", name: "Sicilian Defense: Dragon Variation, Yugoslav Attack", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","g7g6","c1e3","f8g7","f2f3","e8g8"] },
  { eco: "B80", name: "Sicilian Defense: Scheveningen Variation", uci: ["e2e4","c7c5","g1f3","e7e6","d2d4","c5d4","f3d4","g8f6","b1c3","d7d6"] },
  { eco: "B86", name: "Sicilian Defense: Sozin Attack", uci: ["e2e4","c7c5","g1f3","e7e6","d2d4","c5d4","f3d4","g8f6","b1c3","d7d6","f1c4"] },
  { eco: "B90", name: "Sicilian Defense: Najdorf Variation", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","a7a6"] },
  { eco: "B90", name: "Sicilian Defense: Najdorf Variation, English Attack", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","a7a6","c1e3"] },
  { eco: "B97", name: "Sicilian Defense: Najdorf Variation, Poisoned Pawn Variation", uci: ["e2e4","c7c5","g1f3","d7d6","d2d4","c5d4","f3d4","g8f6","b1c3","a7a6","c1g5","e7e6","f2f4","d8b6"] },
  { eco: "C00", name: "French Defense", uci: ["e2e4","e7e6"] },
  { eco: "C00", name: "French Defense", uci: ["e2e4","e7e6","d2d4","d7d5"] },
  { eco: "C01", name: "French Defense: Exchange Variation", uci: ["e2e4","e7e6","d2d4","d7d5","e4d5"] },
  { eco: "C01", name: "French Defense: Exchange Variation", uci: ["e2e4","e7e6","d2d4","d7d5","e4d5","e6d5","g1f3"] },
  { eco: "C02", name: "French Defense: Advance Variation", uci: ["e2e4","e7e6","d2d4","d7d5","e4e5"] },
  { eco: "C02", name: "French Defense: Advance Variation", uci: ["e2e4","e7e6","d2d4","d7d5","e4e5","c7c5"] },
  { eco: "C03", name: "French Defense: Tarrasch Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1d2"] },
  { eco: "C10", name: "French Defense: Paulsen Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1c3"] },
  { eco: "C10", name: "French Defense: Rubinstein Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1c3","d5e4"] },
  { eco: "C11", name: "French Defense: Classical Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1c3","g8f6"] },
  { eco: "C11", name: "French Defense: Steinitz Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1c3","a7a6","g1f3","g8f6","e4e5","f6d7"] },
  { eco: "C12", name: "French Defense: McCutcheon Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1c3","g8f6","c1g5","f8b4"] },
  { eco: "C13", name: "French Defense: Classical Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1c3","g8f6","c1g5","d5e4","c3e4","f8e7"] },
  { eco: "C15", name: "French Defense: Winawer Variation", uci: ["e2e4","e7e6","d2d4","d7d5","b1c3","f8b4"] },
  { eco: "C20", name: "King's Pawn Game", uci: ["e2e4","e7e5"] },
  { eco: "C20", name: "Center Game", uci: ["e2e4","e7e5","d2d4"] },
  { eco: "C21", name: "Center Game", uci: ["e2e4","e7e5","d2d4","e5d4","d1d4"] },
  { eco: "C21", name: "Danish Gambit", uci: ["e2e4","e7e5","d2d4","e5d4","c2c3"] },
  { eco: "C21", name: "Center Game: Lanc-Arnold Gambit", uci: ["e2e4","e7e5","d2d4","e5d4","g1f3","f8c5","c2c3"] },
  { eco: "C22", name: "Center Game: Hall Variation", uci: ["e2e4","e7e5","d2d4","e5d4","d1d4","b8c6","d4c4"] },
  { eco: "C22", name: "Center Game: Paulsen Attack Variation", uci: ["e2e4","e7e5","d2d4","e5d4","d1d4","b8c6","d4e3"] },
  { eco: "C23", name: "Bishop's Opening", uci: ["e2e4","e7e5","f1c4"] },
  { eco: "C25", name: "Vienna Game", uci: ["e2e4","e7e5","b1c3"] },
  { eco: "C26", name: "Vienna Game: Stanley Variation", uci: ["e2e4","e7e5","b1c3","g8f6","f1c4"] },
  { eco: "C27", name: "Vienna Game: Frankenstein-Dracula Variation", uci: ["e2e4","e7e5","b1c3","g8f6","f1c4","f6e4"] },
  { eco: "C29", name: "Vienna Game: Vienna Gambit", uci: ["e2e4","e7e5","b1c3","g8f6","f2f4"] },
  { eco: "C30", name: "King's Gambit", uci: ["e2e4","e7e5","f2f4"] },
  { eco: "C30", name: "King's Gambit Declined: Classical Variation", uci: ["e2e4","e7e5","f2f4","f8c5"] },
  { eco: "C30", name: "King's Gambit Declined: Classical Variation", uci: ["e2e4","e7e5","f2f4","f8c5","g1f3","d7d6","c2c3"] },
  { eco: "C31", name: "King's Gambit Declined: Falkbeer Countergambit", uci: ["e2e4","e7e5","f2f4","d7d5"] },
  { eco: "C33", name: "King's Gambit Accepted", uci: ["e2e4","e7e5","f2f4","e5f4"] },
  { eco: "C33", name: "King's Gambit Accepted: Bishop's Gambit", uci: ["e2e4","e7e5","f2f4","e5f4","f1c4"] },
  { eco: "C34", name: "King's Gambit Accepted: King's Knight's Gambit", uci: ["e2e4","e7e5","f2f4","e5f4","g1f3"] },
  { eco: "C34", name: "King's Gambit Accepted: Fischer Defense", uci: ["e2e4","e7e5","f2f4","e5f4","g1f3","d7d6"] },
  { eco: "C34", name: "King's Gambit Accepted: King's Knight's Gambit", uci: ["e2e4","e7e5","f2f4","e5f4","g1f3","g7g5"] },
  { eco: "C36", name: "King's Gambit Accepted: Modern Defense", uci: ["e2e4","e7e5","f2f4","e5f4","g1f3","d7d5"] },
  { eco: "C36", name: "King's Gambit Accepted: Modern Defense", uci: ["e2e4","e7e5","f2f4","e5f4","g1f3","d7d5","e4d5"] },
  { eco: "C37", name: "King's Gambit Accepted: Muzio Gambit, Wild Muzio Gambit", uci: ["e2e4","e7e5","f2f4","e5f4","g1f3","g7g5","f1c4","g5g4","e1g1"] },
  { eco: "C39", name: "King's Gambit Accepted: Kieseritzky Gambit", uci: ["e2e4","e7e5","f2f4","e5f4","g1f3","g7g5","h2h4","g5g4","f3e5"] },
  { eco: "C40", name: "Elephant Gambit", uci: ["e2e4","e7e5","g1f3","d7d5"] },
  { eco: "C40", name: "Latvian Gambit", uci: ["e2e4","e7e5","g1f3","f7f5"] },
  { eco: "C41", name: "Philidor Defense", uci: ["e2e4","e7e5","g1f3","d7d6"] },
  { eco: "C41", name: "Philidor Defense", uci: ["e2e4","e7e5","g1f3","d7d6","d2d4"] },
  { eco: "C41", name: "Philidor Defense: Exchange Variation", uci: ["e2e4","e7e5","g1f3","d7d6","d2d4","e5d4"] },
  { eco: "C41", name: "Philidor Defense: Hanham Variation", uci: ["e2e4","e7e5","g1f3","d7d6","d2d4","b8d7"] },
  { eco: "C41", name: "Philidor Defense: Philidor Countergambit", uci: ["e2e4","e7e5","g1f3","d7d6","d2d4","f7f5"] },
  { eco: "C41", name: "Philidor Defense: Exchange Variation", uci: ["e2e4","e7e5","g1f3","d7d6","d2d4","e5d4","f3d4"] },
  { eco: "C41", name: "Philidor Defense: Albin-Blackburne Gambit", uci: ["e2e4","e7e5","g1f3","d7d6","d2d4","c8g4","d4e5","b8d7"] },
  { eco: "C42", name: "Petrov's Defense", uci: ["e2e4","e7e5","g1f3","g8f6"] },
  { eco: "C42", name: "Petrov's Defense", uci: ["e2e4","e7e5","g1f3","g8f6","f3e5"] },
  { eco: "C42", name: "Petrov's Defense: Three Knights Game", uci: ["e2e4","e7e5","g1f3","g8f6","b1c3"] },
  { eco: "C42", name: "Petrov's Defense: Stafford Gambit", uci: ["e2e4","e7e5","g1f3","g8f6","f3e5","b8c6"] },
  { eco: "C42", name: "Petrov's Defense: Cochrane Gambit", uci: ["e2e4","e7e5","g1f3","g8f6","f3e5","d7d6","e5f7"] },
  { eco: "C42", name: "Petrov's Defense: Stafford Gambit Accepted", uci: ["e2e4","e7e5","g1f3","g8f6","f3e5","b8c6","e5c6","d7c6"] },
  { eco: "C42", name: "Petrov's Defense: Classical Attack", uci: ["e2e4","e7e5","g1f3","g8f6","f3e5","d7d6","e5f3","f6e4","d2d4"] },
  { eco: "C42", name: "Petrov's Defense: Cozio Attack", uci: ["e2e4","e7e5","g1f3","g8f6","f3e5","d7d6","e5f3","f6e4","d1e2"] },
  { eco: "C42", name: "Petrov's Defense: French Attack", uci: ["e2e4","e7e5","g1f3","g8f6","f3e5","d7d6","e5f3","f6e4","d2d3"] },
  { eco: "C43", name: "Petrov's Defense: Modern Attack", uci: ["e2e4","e7e5","g1f3","g8f6","d2d4"] },
  { eco: "C43", name: "Petrov's Defense: Modern Attack", uci: ["e2e4","e7e5","g1f3","g8f6","d2d4","e5d4"] },
  { eco: "C44", name: "Ponziani Opening", uci: ["e2e4","e7e5","g1f3","b8c6","c2c3"] },
  { eco: "C44", name: "Scotch Game", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4"] },
  { eco: "C44", name: "Scotch Game", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4"] },
  { eco: "C44", name: "Scotch Game: Göring Gambit", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","c2c3"] },
  { eco: "C44", name: "Scotch Game: Scotch Gambit", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f1c4"] },
  { eco: "C44", name: "Scotch Game: Benima Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8e7","d2d4","e5d4"] },
  { eco: "C44", name: "Scotch Game: Haxo Gambit", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f1c4","f8c5"] },
  { eco: "C45", name: "Scotch Game: Classical Variation", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f3d4","f8c5"] },
  { eco: "C45", name: "Scotch Game: Malaniuk Variation", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f3d4","f8b4"] },
  { eco: "C45", name: "Scotch Game: Schmidt Variation", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f3d4","g8f6"] },
  { eco: "C45", name: "Scotch Game: Steinitz Variation", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f3d4","d8h4"] },
  { eco: "C45", name: "Scotch Game: Alekhine Gambit", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f3d4","g8f6","e4e5"] },
  { eco: "C45", name: "Scotch Game: Mieses Variation", uci: ["e2e4","e7e5","g1f3","b8c6","d2d4","e5d4","f3d4","g8f6","d4c6","b7c6","e4e5"] },
  { eco: "C46", name: "Three Knights Opening", uci: ["e2e4","e7e5","g1f3","b8c6","b1c3"] },
  { eco: "C46", name: "Three Knights Opening", uci: ["e2e4","e7e5","g1f3","b8c6","b1c3","f8b4"] },
  { eco: "C47", name: "Four Knights Game", uci: ["e2e4","e7e5","g1f3","b8c6","b1c3","g8f6"] },
  { eco: "C47", name: "Four Knights Game: Italian Variation", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","g8f6","b1c3"] },
  { eco: "C47", name: "Four Knights Game: Scotch Variation", uci: ["e2e4","e7e5","g1f3","b8c6","b1c3","g8f6","d2d4"] },
  { eco: "C47", name: "Four Knights Game: Scotch Variation Accepted", uci: ["e2e4","e7e5","g1f3","b8c6","b1c3","g8f6","d2d4","e5d4"] },
  { eco: "C48", name: "Four Knights Game: Spanish Variation", uci: ["e2e4","e7e5","g1f3","b8c6","b1c3","g8f6","f1b5"] },
  { eco: "C50", name: "Italian Game", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4"] },
  { eco: "C50", name: "Italian Game: Giuoco Piano", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5"] },
  { eco: "C50", name: "Italian Game: Hungarian Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8e7"] },
  { eco: "C50", name: "Italian Game: Giuoco Pianissimo", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5","d2d3"] },
  { eco: "C50", name: "Italian Game: Deutz Gambit", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5","e1g1","g8f6","d2d4"] },
  { eco: "C51", name: "Italian Game: Evans Gambit", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5","b2b4"] },
  { eco: "C51", name: "Italian Game: Evans Gambit Accepted", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5","b2b4","c5b4"] },
  { eco: "C51", name: "Italian Game: Evans Gambit Declined", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5","b2b4","c5b6"] },
  { eco: "C53", name: "Italian Game: Classical Variation", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5","c2c3"] },
  { eco: "C53", name: "Italian Game: Bird's Attack", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","f8c5","c2c3","g8f6","b2b4"] },
  { eco: "C55", name: "Italian Game: Two Knights Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","g8f6"] },
  { eco: "C55", name: "Italian Game: Two Knights Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","g8f6","b1c3","f6e4","c3e4","d7d5"] },
  { eco: "C56", name: "Italian Game: Scotch Invitation Declined", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","g8f6","d2d4","d7d6"] },
  { eco: "C57", name: "Italian Game: Two Knights Defense, Fried Liver Attack", uci: ["e2e4","e7e5","g1f3","b8c6","f1c4","g8f6","f3g5","d7d5","e4d5","f6d5","g5f7"] },
  { eco: "C60", name: "Ruy Lopez", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5"] },
  { eco: "C60", name: "Ruy Lopez: Cozio Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","g8e7"] },
  { eco: "C61", name: "Ruy Lopez: Bird Variation", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","c6d4"] },
  { eco: "C62", name: "Ruy Lopez: Steinitz Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","d7d6"] },
  { eco: "C62", name: "Ruy Lopez: Steinitz Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","d7d6","d2d4"] },
  { eco: "C63", name: "Ruy Lopez: Schliemann Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","f7f5"] },
  { eco: "C64", name: "Ruy Lopez: Classical Variation", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","f8c5"] },
  { eco: "C65", name: "Ruy Lopez: Berlin Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","g8f6"] },
  { eco: "C65", name: "Ruy Lopez: Berlin Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","g8f6","e1g1"] },
  { eco: "C67", name: "Ruy Lopez: Open Berlin Defense, Showalter Variation", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","g8f6","e1g1","f6e4","d2d4","e4d6","b5a4"] },
  { eco: "C68", name: "Ruy Lopez: Exchange Variation", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5c6"] },
  { eco: "C70", name: "Ruy Lopez: Morphy Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6"] },
  { eco: "C78", name: "Ruy Lopez: Morphy Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1"] },
  { eco: "C78", name: "Ruy Lopez: Morphy Defense, Arkhangelsk Variation", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1","b7b5","a4b3","c8b7"] },
  { eco: "C80", name: "Ruy Lopez: Open", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1","f6e4"] },
  { eco: "C84", name: "Ruy Lopez: Closed", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1","f8e7"] },
  { eco: "C88", name: "Ruy Lopez: Closed, Anti-Marshall", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1","f8e7","f1e1","b7b5","a4b3","e8g8","a2a4"] },
  { eco: "C89", name: "Ruy Lopez: Marshall Attack", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1","f8e7","f1e1","b7b5","a4b3","e8g8","c2c3","d7d5"] },
  { eco: "C94", name: "Ruy Lopez: Closed, Breyer Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1","f8e7","f1e1","b7b5","a4b3","d7d6","c2c3","e8g8","h2h3","c6b8"] },
  { eco: "C97", name: "Ruy Lopez: Closed, Chigorin Defense", uci: ["e2e4","e7e5","g1f3","b8c6","f1b5","a7a6","b5a4","g8f6","e1g1","f8e7","f1e1","b7b5","a4b3","d7d6","c2c3","e8g8","h2h3","c6a5"] },
  { eco: "D00", name: "Queen's Pawn Game: Accelerated London System", uci: ["d2d4","d7d5","c1f4"] },
  { eco: "D01", name: "Rapport-Jobava System", uci: ["d2d4","d7d5","b1c3","g8f6","c1f4"] },
  { eco: "D01", name: "Richter-Veresov Attack", uci: ["d2d4","g8f6","b1c3","d7d5","c1g5"] },
  { eco: "D01", name: "Rapport-Jobava System", uci: ["d2d4","d7d5","b1c3","g8f6","c1f4","e7e6"] },
  { eco: "D01", name: "Richter-Veresov Attack", uci: ["d2d4","g8f6","b1c3","d7d5","c1g5","c8f5"] },
  { eco: "D02", name: "Queen's Pawn Game: London System", uci: ["d2d4","d7d5","g1f3","g8f6","c1f4"] },
  { eco: "D02", name: "Queen's Pawn Game: London System", uci: ["d2d4","d7d5","g1f3","g8f6","c1f4","c7c5","e2e3"] },
  { eco: "D03", name: "Queen's Pawn Game: Torre Attack", uci: ["d2d4","d7d5","g1f3","g8f6","c1g5"] },
  { eco: "D03", name: "Queen's Pawn Game: Torre Attack", uci: ["d2d4","d7d5","g1f3","g8f6","c1g5","e7e6","e2e3","c7c5","b1d2"] },
  { eco: "D04", name: "Queen's Pawn Game: Colle System", uci: ["d2d4","d7d5","g1f3","g8f6","e2e3"] },
  { eco: "D05", name: "Queen's Pawn Game: Colle System", uci: ["d2d4","d7d5","g1f3","g8f6","e2e3","e7e6"] },
  { eco: "D06", name: "Queen's Gambit", uci: ["d2d4","d7d5","c2c4"] },
  { eco: "D06", name: "Queen's Gambit Declined: Baltic Defense", uci: ["d2d4","d7d5","c2c4","c8f5"] },
  { eco: "D07", name: "Queen's Gambit Declined: Chigorin Defense", uci: ["d2d4","d7d5","c2c4","b8c6"] },
  { eco: "D07", name: "Queen's Gambit Declined: Chigorin Defense", uci: ["d2d4","d7d5","c2c4","b8c6","b1c3"] },
  { eco: "D08", name: "Queen's Gambit Declined: Albin Countergambit", uci: ["d2d4","d7d5","c2c4","e7e5"] },
  { eco: "D10", name: "Slav Defense", uci: ["d2d4","d7d5","c2c4","c7c6"] },
  { eco: "D10", name: "Slav Defense", uci: ["d2d4","d7d5","c2c4","c7c6","b1c3"] },
  { eco: "D10", name: "Slav Defense: Exchange Variation", uci: ["d2d4","d7d5","c2c4","c7c6","c4d5"] },
  { eco: "D11", name: "Slav Defense: Modern Line", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3"] },
  { eco: "D11", name: "Slav Defense: Quiet Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","e2e3"] },
  { eco: "D11", name: "Slav Defense: Modern Line", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","g2g3","d5c4","f1g2","g7g6"] },
  { eco: "D13", name: "Slav Defense: Exchange Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","c4d5","c6d5"] },
  { eco: "D15", name: "Slav Defense: Chebanenko Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","a7a6"] },
  { eco: "D15", name: "Slav Defense: Schlechter Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","g7g6"] },
  { eco: "D15", name: "Slav Defense: Süchting Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","d8b6"] },
  { eco: "D15", name: "Slav Defense: Two Knights Attack", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","d5c4"] },
  { eco: "D17", name: "Slav Defense: Czech Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","d5c4","a2a4","c8f5"] },
  { eco: "D20", name: "Queen's Gambit Accepted", uci: ["d2d4","d7d5","c2c4","d5c4"] },
  { eco: "D20", name: "Queen's Gambit Accepted: Old Variation", uci: ["d2d4","d7d5","c2c4","d5c4","e2e3"] },
  { eco: "D21", name: "Queen's Gambit Accepted: Normal Variation", uci: ["d2d4","d7d5","c2c4","d5c4","g1f3"] },
  { eco: "D23", name: "Queen's Gambit Accepted", uci: ["d2d4","d7d5","c2c4","d5c4","g1f3","g8f6"] },
  { eco: "D25", name: "Queen's Gambit Accepted: Normal Variation", uci: ["d2d4","d7d5","c2c4","d5c4","g1f3","g8f6","e2e3"] },
  { eco: "D26", name: "Queen's Gambit Accepted: Classical Defense", uci: ["d2d4","d7d5","c2c4","d5c4","g1f3","g8f6","e2e3","e7e6","f1c4","c7c5"] },
  { eco: "D30", name: "Queen's Gambit Declined", uci: ["d2d4","d7d5","c2c4","e7e6"] },
  { eco: "D30", name: "Semi-Slav Defense: Quiet Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","e2e3","e7e6","b1d2"] },
  { eco: "D31", name: "Semi-Slav Defense: Accelerated Move Order", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c6"] },
  { eco: "D31", name: "Semi-Slav Defense: Anti-Noteboom, Stonewall Variation", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c6","e2e3","f7f5"] },
  { eco: "D31", name: "Semi-Slav Defense: Noteboom Variation", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c6","g1f3","d5c4"] },
  { eco: "D31", name: "Semi-Slav Defense: Gunderam Gambit", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c6","e2e4","d5e4","f2f3"] },
  { eco: "D32", name: "Tarrasch Defense", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c5"] },
  { eco: "D32", name: "Tarrasch Defense: Schara Gambit", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c5","c4d5","c5d4"] },
  { eco: "D32", name: "Tarrasch Defense: Marshall Gambit", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c5","c4d5","e6d5","e2e4"] },
  { eco: "D32", name: "Tarrasch Defense: Two Knights Variation", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c5","c4d5","e6d5","g1f3"] },
  { eco: "D32", name: "Tarrasch Defense: Symmetrical Variation", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","c7c5","e2e3","g8f6","g1f3","b8c6"] },
  { eco: "D35", name: "Queen's Gambit Declined: Normal Defense", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","g8f6"] },
  { eco: "D35", name: "Queen's Gambit Declined: Exchange Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","d7d5","c4d5"] },
  { eco: "D37", name: "Queen's Gambit Declined: Three Knights Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","d7d5","b1c3"] },
  { eco: "D38", name: "Queen's Gambit Declined: Ragozin Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","d7d5","b1c3","f8b4"] },
  { eco: "D40", name: "Queen's Gambit Declined: Semi-Tarrasch Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","d7d5","b1c3","c7c5"] },
  { eco: "D43", name: "Semi-Slav Defense", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","e7e6"] },
  { eco: "D43", name: "Semi-Slav Defense: Anti-Moscow Gambit", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","e7e6","c1g5","h7h6","g5h4"] },
  { eco: "D43", name: "Semi-Slav Defense: Moscow Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","e7e6","c1g5","h7h6","g5f6","d8f6"] },
  { eco: "D44", name: "Semi-Slav Defense: Botvinnik Variation", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","e7e6","c1g5","d5c4","e2e4"] },
  { eco: "D45", name: "Semi-Slav Defense: Main Line", uci: ["d2d4","d7d5","c2c4","c7c6","b1c3","g8f6","e2e3","e7e6","g1f3"] },
  { eco: "D45", name: "Semi-Slav Defense: Accelerated Meran Variation", uci: ["d2d4","d7d5","c2c4","c7c6","b1c3","g8f6","e2e3","e7e6","g1f3","a7a6"] },
  { eco: "D45", name: "Semi-Slav Defense: Normal Variation", uci: ["d2d4","d7d5","c2c4","c7c6","b1c3","g8f6","e2e3","e7e6","g1f3","b8d7"] },
  { eco: "D47", name: "Semi-Slav Defense: Meran Variation", uci: ["d2d4","d7d5","c2c4","c7c6","b1c3","g8f6","e2e3","e7e6","g1f3","b8d7","f1d3","d5c4","d3c4","b7b5"] },
  { eco: "D52", name: "Queen's Gambit Declined: Cambridge Springs Defense", uci: ["d2d4","d7d5","c2c4","c7c6","g1f3","g8f6","b1c3","e7e6","c1g5","b8d7","e2e3","d8a5"] },
  { eco: "D53", name: "Queen's Gambit Declined", uci: ["d2d4","d7d5","c2c4","e7e6","b1c3","g8f6","c1g5","f8e7"] },
  { eco: "D53", name: "Queen's Gambit Declined: Lasker Defense", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","d7d5","c1g5","f8e7","e2e3","f6e4"] },
  { eco: "D58", name: "Queen's Gambit Declined: Tartakower Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","d7d5","b1c3","f8e7","c1g5","h7h6","g5h4","e8g8","e2e3","b7b6"] },
  { eco: "D60", name: "Queen's Gambit Declined: Orthodox Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","d7d5","b1c3","f8e7","c1g5","e8g8","e2e3","b8d7"] },
  { eco: "D70", name: "Neo-Grünfeld Defense: Goglidze Attack", uci: ["d2d4","g8f6","c2c4","g7g6","f2f3","d7d5"] },
  { eco: "D71", name: "Neo-Grünfeld Defense: Exchange Variation", uci: ["d2d4","g8f6","c2c4","g7g6","g2g3","f8g7","f1g2","d7d5","c4d5","f6d5"] },
  { eco: "D80", name: "Grünfeld Defense", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","d7d5"] },
  { eco: "D82", name: "Grünfeld Defense: Brinckmann Attack", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","d7d5","c1f4"] },
  { eco: "D85", name: "Grünfeld Defense: Exchange Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","d7d5","c4d5","f6d5"] },
  { eco: "D90", name: "Grünfeld Defense: Three Knights Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","d7d5","g1f3"] },
  { eco: "D90", name: "Grünfeld Defense: Flohr Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","d7d5","g1f3","f8g7","d1a4"] },
  { eco: "D96", name: "Grünfeld Defense: Russian Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","d7d5","g1f3","f8g7","d1b3"] },
  { eco: "E00", name: "Catalan Opening", uci: ["d2d4","g8f6","c2c4","e7e6","g2g3"] },
  { eco: "E00", name: "Catalan Opening", uci: ["d2d4","g8f6","c2c4","e7e6","g2g3","d7d5"] },
  { eco: "E01", name: "Catalan Opening: Open Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g2g3","d7d5","f1g2"] },
  { eco: "E01", name: "Catalan Opening: Tarrasch Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g2g3","d7d5","f1g2","c7c5","g1f3","b8c6"] },
  { eco: "E06", name: "Catalan Opening: Closed", uci: ["d2d4","g8f6","c2c4","e7e6","g2g3","d7d5","f1g2","f8e7","g1f3"] },
  { eco: "E10", name: "Blumenfeld Countergambit", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","c7c5","d4d5","b7b5"] },
  { eco: "E11", name: "Bogo-Indian Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","f8b4"] },
  { eco: "E11", name: "Bogo-Indian Defense: Exchange Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","f8b4","c1d2","b4d2"] },
  { eco: "E11", name: "Bogo-Indian Defense: Haiti Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","f8b4","c1d2","b8c6"] },
  { eco: "E11", name: "Bogo-Indian Defense: Nimzowitsch Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","f8b4","c1d2","d8e7"] },
  { eco: "E11", name: "Bogo-Indian Defense: Retreat Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","f8b4","c1d2","b4e7"] },
  { eco: "E11", name: "Bogo-Indian Defense: Vitolins Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","f8b4","c1d2","c7c5"] },
  { eco: "E11", name: "Bogo-Indian Defense: Wade-Smyslov Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","f8b4","c1d2","a7a5"] },
  { eco: "E12", name: "Queen's Indian Defense", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6"] },
  { eco: "E12", name: "Queen's Indian Defense: Kasparov Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","b1c3"] },
  { eco: "E12", name: "Queen's Indian Defense: Petrosian Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","a2a3"] },
  { eco: "E12", name: "Queen's Indian Defense: Kasparov-Petrosian Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","a2a3","c8b7","b1c3"] },
  { eco: "E14", name: "Queen's Indian Defense: Spassky System", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","e2e3"] },
  { eco: "E14", name: "Queen's Indian Defense: Spassky System3", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","e2e3","c8b7","f1d3","c7c5"] },
  { eco: "E15", name: "Queen's Indian Defense: Fianchetto Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","g2g3"] },
  { eco: "E16", name: "Queen's Indian Defense: Capablanca Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","g2g3","c8b7","f1g2","f8b4"] },
  { eco: "E17", name: "Queen's Indian Defense: Traditional Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","g2g3","c8b7","f1g2","f8e7"] },
  { eco: "E17", name: "Queen's Indian Defense: Classical Variation", uci: ["d2d4","g8f6","c2c4","e7e6","g1f3","b7b6","g2g3","c8b7","f1g2","f8e7","e1g1"] },
  { eco: "E20", name: "Nimzo-Indian Defense", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4"] },
  { eco: "E21", name: "Nimzo-Indian Defense: Three Knights Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","g1f3"] },
  { eco: "E24", name: "Nimzo-Indian Defense: Sämisch Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","a2a3"] },
  { eco: "E30", name: "Nimzo-Indian Defense: Leningrad Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","c1g5"] },
  { eco: "E32", name: "Nimzo-Indian Defense: Classical Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","d1c2"] },
  { eco: "E40", name: "Nimzo-Indian Defense: Rubinstein System", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","e2e3"] },
  { eco: "E43", name: "Nimzo-Indian Defense: St. Petersburg Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","e2e3","b7b6"] },
  { eco: "E46", name: "Nimzo-Indian Defense: Normal Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","e2e3","e8g8"] },
  { eco: "E46", name: "Nimzo-Indian Defense: Reshevsky Variation", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","e2e3","e8g8","g1e2"] },
  { eco: "E50", name: "Nimzo-Indian Defense", uci: ["d2d4","g8f6","c2c4","e7e6","b1c3","f8b4","e2e3","e8g8","g1f3"] },
  { eco: "E60", name: "King's Indian Defense: Fianchetto Variation", uci: ["d2d4","g8f6","c2c4","g7g6","g1f3","f8g7","g2g3"] },
  { eco: "E60", name: "Grünfeld Defense: Counterthrust Variation", uci: ["d2d4","g8f6","c2c4","g7g6","g2g3","f8g7","f1g2","d7d5"] },
  { eco: "E61", name: "King's Indian Defense", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3"] },
  { eco: "E61", name: "King's Indian Defense: Smyslov Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","g1f3","d7d6","c1g5"] },
  { eco: "E70", name: "King's Indian Defense: Normal Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4"] },
  { eco: "E70", name: "King's Indian Defense: Accelerated Averbakh Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","c1g5"] },
  { eco: "E70", name: "King's Indian Defense: Kramer Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","g1e2"] },
  { eco: "E71", name: "King's Indian Defense: Makogonov Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","h2h3"] },
  { eco: "E73", name: "King's Indian Defense: Averbakh Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","f1e2","e8g8","c1g5"] },
  { eco: "E76", name: "King's Indian Defense: Four Pawns Attack", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","f2f4"] },
  { eco: "E80", name: "King's Indian Defense: Sämisch Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","f2f3"] },
  { eco: "E91", name: "King's Indian Defense: Orthodox Variation", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","g1f3","e8g8","f1e2"] },
  { eco: "E97", name: "King's Indian Defense: Orthodox Variation, Bayonet Attack", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","g1f3","e8g8","f1e2","e7e5","e1g1","b8c6","d4d5","c6e7","b2b4"] },
  { eco: "E98", name: "King's Indian Defense: Orthodox Variation, Classical System", uci: ["d2d4","g8f6","c2c4","g7g6","b1c3","f8g7","e2e4","d7d6","g1f3","e8g8","f1e2","e7e5","e1g1","b8c6","d4d5","c6e7","f3e1"] },
];

interface IndexedEcoEntry extends EcoEntry {
  ply: number;
}

let openingByFen4: Map<string, IndexedEcoEntry> | null = null;

function preferIndexed(
  candidate: IndexedEcoEntry,
  current: IndexedEcoEntry,
): boolean {
  if (candidate.ply !== current.ply) return candidate.ply > current.ply;
  if (candidate.eco !== current.eco) return candidate.eco > current.eco;
  return candidate.name.length > current.name.length;
}

function buildOpeningByFen4(): Map<string, IndexedEcoEntry> {
  const map = new Map<string, IndexedEcoEntry>();
  for (const line of BUNDLED_ECO_LINES) {
    const pos = Chess.default();
    let legal = true;
    for (const uci of line.uci) {
      const move = resolveLegalMoveFromUci(pos, uci);
      if (!move) {
        legal = false;
        break;
      }
      pos.play(move);
    }
    if (!legal || line.uci.length === 0) continue;
    const fen4 = toFen4(makeFen(pos.toSetup()));
    const candidate: IndexedEcoEntry = {
      eco: line.eco,
      name: line.name,
      ply: line.uci.length,
    };
    const current = map.get(fen4);
    if (!current || preferIndexed(candidate, current)) {
      map.set(fen4, candidate);
    }
  }
  return map;
}

function getOpeningByFen4(): Map<string, IndexedEcoEntry> {
  if (!openingByFen4) {
    openingByFen4 = buildOpeningByFen4();
  }
  return openingByFen4;
}

export function lookupOpeningByFen4(fen4: string): EcoEntry | null {
  const found = getOpeningByFen4().get(toFen4(fen4));
  if (!found) return null;
  return { eco: found.eco, name: found.name };
}

export function isBookPosition(fen4: string): boolean {
  return lookupOpeningByFen4(fen4) !== null;
}

function isUciMoveList(
  moves: ReadonlyArray<{ fen4: string } | string>,
): moves is readonly string[] {
  return moves.every((move) => typeof move === "string");
}

export function lookupOpeningByMoves(
  moves: ReadonlyArray<{ fen4: string } | string>,
): DetectedOpening | null {
  if (moves.length === 0) return null;

  if (isUciMoveList(moves)) {
    const pos = Chess.default();
    let best: DetectedOpening | null = null;
    for (let index = 0; index < moves.length; index += 1) {
      const move = resolveLegalMoveFromUci(pos, moves[index]);
      if (!move) break;
      pos.play(move);
      const entry = lookupOpeningByFen4(toFen4(makeFen(pos.toSetup())));
      if (entry) {
        best = { eco: entry.eco, name: entry.name, ply: index + 1 };
      }
    }
    return best;
  }

  let best: DetectedOpening | null = null;
  for (let index = 0; index < moves.length; index += 1) {
    const move = moves[index];
    if (typeof move === "string") continue;
    const entry = lookupOpeningByFen4(move.fen4);
    if (entry) {
      best = { eco: entry.eco, name: entry.name, ply: index + 1 };
    }
  }
  return best;
}

export function formatOpeningLabel(
  opening: DetectedOpening | EcoEntry | null,
  ply?: number,
): string {
  if (opening) return `${opening.eco} ${opening.name}`;
  if (ply === 0) return "Starting position";
  return "Unclassified opening";
}
