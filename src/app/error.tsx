"use client";

import Link from "next/link";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function AppError({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error("[EloTwin] Unhandled route error:", error);
  }, [error]);

  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-5 px-6 py-16 text-center">
      <div
        className="flex size-12 items-center justify-center rounded-xl border border-brass/50 bg-cream font-serif text-3xl text-[#141513]"
        aria-hidden="true"
      >
        ♔
      </div>
      <div className="flex flex-col gap-2">
        <h1 className="font-serif text-3xl tracking-tight">
          Something went off-book.
        </h1>
        <p className="text-muted-foreground text-sm leading-relaxed">
          An unexpected error interrupted this page. You can retry or head back
          to pick another twin.
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button onClick={() => retry()}>Try again</Button>
        <Button asChild variant="outline">
          <Link href="/">Back to home</Link>
        </Button>
      </div>
    </main>
  );
}
