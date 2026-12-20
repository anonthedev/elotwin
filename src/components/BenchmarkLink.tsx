const BENCHMARK_URL = "https://elotwin-benchmark.vercel.app";

export function BenchmarkLink() {
  return (
    <a
      href={BENCHMARK_URL}
      className="rounded-full border border-brass/35 bg-brass/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-brass transition-colors hover:bg-brass/20"
    >
      Benchmark
    </a>
  );
}
