import { Suspense } from "react";
import { DynamicMarker } from "@/components/DynamicMarker";
import { PlayView } from "@/components/PlayView";
import { twinOgMetadata } from "@/lib/og/metadata";

export async function generateMetadata({
  searchParams,
}: PageProps<"/play">) {
  const params = await searchParams;
  return twinOgMetadata({
    chesscom: params.chesscom,
    lichess: params.lichess,
    path: "/play",
  });
}

export default function PlayPage() {
  return (
    <>
    <Suspense fallback={null}>
      <DynamicMarker />
    </Suspense>
    <Suspense
      fallback={
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 px-6 py-8 font-sans">
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            Loading game board...
          </p>
        </main>
      }
    >
      <PlayView />
    </Suspense>
    </>
  );
}
