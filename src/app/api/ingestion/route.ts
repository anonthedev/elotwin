import { after } from "next/server";
import { persistIngestedTwin } from "@/lib/cache/persist-ingested-twin";
import { isSupabaseConfigured } from "@/lib/cache/supabase";
import { hasCachedTwin } from "@/lib/cache/twin-repository";
import { MIN_REQUIRED_GAMES } from "@/lib/ingestion/filter";
import {
  ALREADY_CACHED_ERROR,
  EMPTY_INPUT_ERROR,
  INVALID_USERNAME_ERROR,
  RATE_LIMIT_ERROR,
} from "@/lib/ingestion/messages";
import { runIngestionStream } from "@/lib/ingestion/service";
import type { IngestionStreamEvent, NormalizedGame } from "@/lib/ingestion/types";
import { enforceRateLimits } from "@/lib/security/guard";
import { handlePairKey, parsePlatformHandle } from "@/lib/security/handles";
import { clientIp, RATE_LIMITS } from "@/lib/security/rate-limit";
import { readJsonObject } from "@/lib/security/read-json";

export const maxDuration = 60;

const MAX_BODY_BYTES = 2_048;

function scheduleAfter(task: () => Promise<void>): void {
  try {
    after(task);
  } catch {
    void task();
  }
}

function jsonError(errors: string[], status: number): Response {
  return Response.json(
    { type: "error", errors },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request): Promise<Response> {
  const ip = clientIp(request);
  const limited = await enforceRateLimits(
    [
      {
        bucket: `ingestion:ip:${ip}`,
        limit: RATE_LIMITS.ingestionIp.limit,
        windowMs: RATE_LIMITS.ingestionIp.windowMs,
      },
    ],
    { type: "error", errors: [RATE_LIMIT_ERROR] },
  );
  if (limited) return limited;

  const body = await readJsonObject(request, MAX_BODY_BYTES);
  if (!body.ok) {
    return jsonError([body.error], body.status);
  }

  const lichessUsername = parsePlatformHandle(body.value.lichessUsername);
  const chesscomUsername = parsePlatformHandle(body.value.chesscomUsername);
  if (lichessUsername === null || chesscomUsername === null) {
    return jsonError([INVALID_USERNAME_ERROR], 400);
  }
  if (!lichessUsername && !chesscomUsername) {
    return jsonError([EMPTY_INPUT_ERROR], 400);
  }

  const pairLimited = await enforceRateLimits(
    [
      {
        bucket: `ingestion:pair:${handlePairKey(chesscomUsername, lichessUsername)}`,
        limit: RATE_LIMITS.ingestionPair.limit,
        windowMs: RATE_LIMITS.ingestionPair.windowMs,
      },
    ],
    { type: "error", errors: [RATE_LIMIT_ERROR] },
  );
  if (pairLimited) return pairLimited;

  if (isSupabaseConfigured()) {
    try {
      const exists = await hasCachedTwin(chesscomUsername, lichessUsername);
      if (exists) {
        return jsonError([ALREADY_CACHED_ERROR], 409);
      }
    } catch (err) {
      console.warn("[EloTwin] Cache check before ingestion failed:", err);
    }
  }

  let resolvePersist!: (games: NormalizedGame[] | null) => void;
  const persistPromise = new Promise<NormalizedGame[] | null>((resolve) => {
    resolvePersist = resolve;
  });

  scheduleAfter(async () => {
    const gamesToPersist = await persistPromise;
    if (!gamesToPersist || gamesToPersist.length < MIN_REQUIRED_GAMES) return;
    try {
      await persistIngestedTwin({
        chesscomUsername,
        lichessUsername,
        games: gamesToPersist,
      });
    } catch (err) {
      console.warn("[EloTwin] Server twin save failed:", err);
    }
  });

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const collected: NormalizedGame[] = [];
      let completed: NormalizedGame[] | null = null;
      const send = (event: IngestionStreamEvent) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };

      try {
        for await (const event of runIngestionStream(
          { lichessUsername, chesscomUsername },
          { signal: request.signal },
        )) {
          if (request.signal.aborted) break;
          send(event);
          if (event.type === "initial" || event.type === "batch") {
            collected.push(...event.games);
          } else if (event.type === "error") {
            completed = null;
          } else if (event.type === "done") {
            completed = collected.slice();
          }
        }
      } catch {
        if (!completed && !request.signal.aborted) {
          send({
            type: "error",
            errors: ["Could not reach upstream game service. Try again."],
          });
        }
      } finally {
        resolvePersist(completed);
        try {
          controller.close();
        } catch {
          // Ignore close errors if the client already disconnected.
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
