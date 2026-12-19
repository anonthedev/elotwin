import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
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
          Page not found.
        </h1>
        <p className="text-muted-foreground text-sm leading-relaxed">
          That square doesn&apos;t exist on the board. Head back home to look up
          a chess twin.
        </p>
      </div>
      <Button asChild>
        <Link href="/">Back to home</Link>
      </Button>
    </main>
  );
}
