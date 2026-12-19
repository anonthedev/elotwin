import { normalizeProbMap } from "@/lib/persona/opening-tree";
import type { MaiaModelVariant } from "@/lib/persona/types";
import type {
  BenchCliOptions,
  BenchDeviceOption,
  BenchPlayerSpec,
  BenchReport,
  EvalPhase,
  PhaseMetrics,
  StockfishSampleComparison,
  VariantPhaseReport,
} from "./types";

export const PROBABILITY_FLOOR = 1e-6;

export const DEFAULT_BENCH_ROSTER: ReadonlyArray<BenchPlayerSpec> = [
  { label: "anonthedev (Chess.com)", chesscomUsername: "anonthedev" },
  { label: "thibault (Lichess)", lichessUsername: "thibault" },
  { label: "EricRosen (Lichess)", lichessUsername: "EricRosen" },
  { label: "GothamChess (Chess.com)", chesscomUsername: "GothamChess" },
  { label: "Hikaru (Chess.com)", chesscomUsername: "Hikaru" },
];

export interface MoveScoreSample {
  top1Hit: boolean;
  top3Hit: boolean;
  nll: number;
}

export function scoreMoveDistribution(
  probs: Record<string, number>,
  actualUci: string,
): MoveScoreSample {
  const normalized = normalizeProbMap(probs);
  const ranked = Object.entries(normalized).sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });

  const top1Hit = ranked.length > 0 && ranked[0][0] === actualUci;
  const top3Hit = ranked.slice(0, 3).some(([uci]) => uci === actualUci);
  const actualProb = Math.max(PROBABILITY_FLOOR, normalized[actualUci] ?? 0);
  const nll = -Math.log(actualProb);

  return { top1Hit, top3Hit, nll };
}

class PhaseBucket {
  private count = 0;
  private top1Hits = 0;
  private top3Hits = 0;
  private nllSum = 0;

  add(sample: MoveScoreSample): void {
    this.count += 1;
    if (sample.top1Hit) this.top1Hits += 1;
    if (sample.top3Hit) this.top3Hits += 1;
    this.nllSum += sample.nll;
  }

  summarize(): PhaseMetrics {
    if (this.count === 0) {
      return { positions: 0, top1: 0, top3: 0, perplexity: 0 };
    }
    return {
      positions: this.count,
      top1: this.top1Hits / this.count,
      top3: this.top3Hits / this.count,
      perplexity: Math.exp(this.nllSum / this.count),
    };
  }
}

export class VariantMetricsAccumulator {
  private readonly opening = new PhaseBucket();
  private readonly middlegame = new PhaseBucket();
  private readonly overall = new PhaseBucket();

  record(phase: EvalPhase, probs: Record<string, number>, actualUci: string): void {
    const sample = scoreMoveDistribution(probs, actualUci);
    if (phase === "opening") {
      this.opening.add(sample);
    } else {
      this.middlegame.add(sample);
    }
    this.overall.add(sample);
  }

  summarize(): VariantPhaseReport {
    return {
      opening: this.opening.summarize(),
      middlegame: this.middlegame.summarize(),
      overall: this.overall.summarize(),
    };
  }
}

function macroAveragePhase(items: PhaseMetrics[]): PhaseMetrics {
  const nonEmpty = items.filter((m) => m.positions > 0);
  if (nonEmpty.length === 0) {
    return { positions: 0, top1: 0, top3: 0, perplexity: 0 };
  }
  const positions = nonEmpty.reduce((s, m) => s + m.positions, 0);
  const top1 = nonEmpty.reduce((s, m) => s + m.top1, 0) / nonEmpty.length;
  const top3 = nonEmpty.reduce((s, m) => s + m.top3, 0) / nonEmpty.length;
  const perplexity =
    nonEmpty.reduce((s, m) => s + m.perplexity, 0) / nonEmpty.length;

  return { positions, top1, top3, perplexity };
}

export function macroAverageVariants(
  reports: VariantPhaseReport[],
): VariantPhaseReport {
  return {
    opening: macroAveragePhase(reports.map((r) => r.opening)),
    middlegame: macroAveragePhase(reports.map((r) => r.middlegame)),
    overall: macroAveragePhase(reports.map((r) => r.overall)),
  };
}

export function macroAverageSfSamples(
  samples: StockfishSampleComparison[],
): StockfishSampleComparison | null {
  if (samples.length === 0) return null;
  return {
    stockMaia: macroAveragePhase(samples.map((s) => s.stockMaia)),
    openingStyle: macroAveragePhase(samples.map((s) => s.openingStyle)),
    fullEloTwin: macroAveragePhase(samples.map((s) => s.fullEloTwin)),
  };
}

export function parseBenchCliArgs(argv: string[]): BenchCliOptions {
  let chesscom: string | undefined;
  let lichess: string | undefined;
  let model: MaiaModelVariant = "5m";
  let device: BenchDeviceOption = "auto";
  let maxGames = 1000;
  let sfPositions = 150;
  let useStockfish = true;
  let refresh = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case "--chesscom":
        chesscom = argv[++i]?.trim();
        break;
      case "--lichess":
        lichess = argv[++i]?.trim();
        break;
      case "--model": {
        const val = argv[++i]?.trim();
        if (val === "5m" || val === "23m") model = val;
        break;
      }
      case "--device": {
        const val = argv[++i]?.trim();
        if (val === "auto" || val === "cuda" || val === "cpu") device = val;
        break;
      }
      case "--max-games": {
        const parsed = Number.parseInt(argv[++i] ?? "", 10);
        if (Number.isFinite(parsed) && parsed >= 20) maxGames = parsed;
        break;
      }
      case "--sf-positions": {
        const parsed = Number.parseInt(argv[++i] ?? "", 10);
        if (Number.isFinite(parsed) && parsed >= 0) sfPositions = parsed;
        break;
      }
      case "--no-stockfish":
        useStockfish = false;
        break;
      case "--refresh":
        refresh = true;
        break;
      case "--json":
        json = true;
        break;
    }
  }

  let players: BenchPlayerSpec[];
  if (chesscom || lichess) {
    const label =
      chesscom && lichess
        ? `${chesscom} + ${lichess}`
        : chesscom
          ? `${chesscom} (Chess.com)`
          : `${lichess} (Lichess)`;
    players = [
      {
        label,
        ...(chesscom ? { chesscomUsername: chesscom } : {}),
        ...(lichess ? { lichessUsername: lichess } : {}),
      },
    ];
  } else {
    players = [...DEFAULT_BENCH_ROSTER];
  }

  return {
    players,
    model,
    device,
    maxGames,
    sfPositions,
    useStockfish,
    refresh,
    json,
  };
}

function fmtCell(m: PhaseMetrics | null): string {
  if (!m || m.positions === 0) return "—";
  return `${(m.top1 * 100).toFixed(1)}% / ${(m.top3 * 100).toFixed(1)}% / ${m.perplexity.toFixed(2)}`;
}

function fmtDelta(
  candidate: PhaseMetrics | null,
  baseline: PhaseMetrics,
): string {
  if (!candidate || candidate.positions === 0 || baseline.positions === 0) {
    return "—";
  }
  const dTop1 = (candidate.top1 - baseline.top1) * 100;
  const dPpl = candidate.perplexity - baseline.perplexity;
  const top1Sign = dTop1 >= 0 ? "+" : "";
  const pplSign = dPpl >= 0 ? "+" : "";
  return `${top1Sign}${dTop1.toFixed(1)}% / ${pplSign}${dPpl.toFixed(2)}`;
}

export function formatBenchTable(report: BenchReport): string {
  const headers = [
    "Player",
    "Phase",
    "Pos",
    "Stock Maia3 (T1/T3/Ppl)",
    "+Opening+Style (T1/T3/Ppl)",
    ...(report.useStockfish ? ["Full EloTwin (T1/T3/Ppl)"] : []),
    "Delta (T1 / Ppl)",
  ];

  const rows: string[][] = [];

  const pushVariantRows = (
    playerLabel: string,
    stock: VariantPhaseReport,
    openStyle: VariantPhaseReport,
    full: VariantPhaseReport | null,
    sfSample?: StockfishSampleComparison | null,
  ) => {
    const phases: Array<{ key: keyof VariantPhaseReport; label: string }> = [
      { key: "opening", label: "Opening (1-20)" },
      { key: "middlegame", label: "Move 11+ (21+)" },
      { key: "overall", label: "Overall" },
    ];

    phases.forEach((p, idx) => {
      const target = full ?? openStyle;
      const row = [
        idx === 0 ? playerLabel : "",
        p.label,
        String(stock[p.key].positions),
        fmtCell(stock[p.key]),
        fmtCell(openStyle[p.key]),
        ...(report.useStockfish ? [fmtCell(full ? full[p.key] : null)] : []),
        fmtDelta(target[p.key], stock[p.key]),
      ];
      rows.push(row);

      if (
        p.key === "middlegame" &&
        report.useStockfish &&
        sfSample &&
        sfSample.fullEloTwin.positions > 0
      ) {
        rows.push([
          "",
          "Move 11+ (SF sample)",
          String(sfSample.fullEloTwin.positions),
          fmtCell(sfSample.stockMaia),
          fmtCell(sfSample.openingStyle),
          fmtCell(sfSample.fullEloTwin),
          fmtDelta(sfSample.fullEloTwin, sfSample.stockMaia),
        ]);
      }
    });
  };

  for (const player of report.players) {
    pushVariantRows(
      `${player.label} [${player.targetElo}]`,
      player.stockMaia,
      player.openingStyle,
      player.fullEloTwin,
      player.sfSample,
    );
  }

  if (report.players.length > 1) {
    pushVariantRows(
      "MACRO AVERAGE",
      report.aggregate.stockMaia,
      report.aggregate.openingStyle,
      report.aggregate.fullEloTwin,
      report.aggregate.sfSample,
    );
  }

  const widths = headers.map((h, col) =>
    Math.max(h.length, ...rows.map((r) => (r[col] ?? "").length)),
  );

  const renderRow = (cells: string[]) =>
    cells.map((c, col) => c.padEnd(widths[col])).join(" | ");
  const separator = widths.map((w) => "-".repeat(w)).join("-+-");

  const devicePart = report.device ? `, device=${report.device}` : "";
  const lines = [
    `EloTwin Benchmark (model=${report.model}${devicePart}, maxGames=${report.maxGames}, stockfish=${report.useStockfish ? "on" : "off"})`,
    renderRow(headers),
    separator,
    ...rows.map(renderRow),
  ];

  return lines.join("\n");
}
