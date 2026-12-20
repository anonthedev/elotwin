import { BenchmarkLink } from "@/components/BenchmarkLink";
import { IngestionForm } from "@/components/IngestionForm";

export default function Home() {
  const showDebugOutput = process.env.NODE_ENV !== "production";

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-9 px-4 py-10 sm:px-6 sm:py-14">
      <header className="relative flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div
              className="flex size-10 items-center justify-center rounded-xl border border-brass/60 bg-cream font-serif text-2xl text-[#141513] shadow-[2px_2px_0_rgba(0,0,0,0.35)]"
              aria-hidden="true"
            >
              ♔
            </div>
            <div className="flex items-baseline gap-2.5">
              <span className="font-serif text-2xl tracking-tight">
                EloTwin
              </span>
              <span className="rounded-full border border-brass/35 bg-brass/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-brass">
                Maia-3 · In-Browser
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <BenchmarkLink />
            <div
              className="hidden h-3 w-28 grid-cols-8 overflow-hidden rounded-full border border-border/70 opacity-85 sm:grid"
              aria-hidden="true"
            >
              {Array.from({ length: 8 }).map((_, idx) => (
                <span
                  key={idx}
                  className={idx % 2 === 0 ? "bg-[#eeeed2]" : "bg-[#4f7959]"}
                />
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <h1 className="font-serif text-4xl leading-[1.06] tracking-tight sm:text-5xl">
            Play anyone&apos;s{" "}
            <span className="italic text-brass">chess twin</span>.
          </h1>
          <p className="text-muted-foreground max-w-2xl text-sm leading-relaxed sm:text-[15px]">
            Enter a Lichess or Chess.com handle to spar against an AI twin
            modeled on their real opening repertoire, rating, and playing
            habits — running locally on your device.
          </p>
        </div>
      </header>

      <IngestionForm showDebugOutput={showDebugOutput} />
    </main>
  );
}
