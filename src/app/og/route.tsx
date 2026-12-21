import { resolveOgPlayer } from "@/lib/og/player";
import { parseOgQuery } from "@/lib/og/query";
import { renderOgJpeg } from "@/lib/og/render";

const CACHE_HEADERS = {
  "Content-Type": "image/jpeg",
  "Cache-Control":
    "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
};

export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = parseOgQuery(url.searchParams);
  const player =
    query && (query.chesscomUsername || query.lichessUsername)
      ? await resolveOgPlayer(query)
      : null;
  const jpeg = await renderOgJpeg(player);

  return new Response(new Uint8Array(jpeg), {
    headers: CACHE_HEADERS,
  });
}
