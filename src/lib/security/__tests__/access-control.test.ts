import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as ingest } from "@/app/api/ingestion/route";
import { PATCH as calibrate } from "@/app/api/twins/calibration/route";
import { GET as readTwin, POST as saveTwin } from "@/app/api/twins/route";
import { CURATED_FEATURED_ROSTER } from "@/lib/cache/featured-roster";
import {
  INVALID_USERNAME_ERROR,
  RATE_LIMIT_ERROR,
} from "@/lib/ingestion/messages";
import {
  sanitizeMeasuredBlunderProfile,
  summarizeBlunderCalibration,
} from "@/lib/persona/guardrail";
import { parsePlatformHandle } from "../handles";
import {
  clientIp,
  consumeMemoryLimit,
  RATE_LIMITS,
  resetRateLimitsForTests,
} from "../rate-limit";

const ENV_KEYS = [
  "SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

describe("launch hardening: rate limits, closed twin writes, and calibration checks", () => {
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    resetRateLimitsForTests();
    for (const key of ENV_KEYS) {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetRateLimitsForTests();
  });

  it("enforces a fixed window and then allows a new window", () => {
    const now = 1_700_000_000_000;
    expect(consumeMemoryLimit("window", 1, 1_000, now).allowed).toBe(true);
    expect(consumeMemoryLimit("window", 1, 1_000, now + 10).allowed).toBe(false);
    expect(consumeMemoryLimit("window", 1, 1_000, now + 1_000).allowed).toBe(
      true,
    );
  });

  it("prefers the platform client IP over a caller-supplied forwarded chain", () => {
    const request = new Request("http://localhost/api/twins", {
      headers: {
        "x-real-ip": "203.0.113.10",
        "x-forwarded-for": "198.51.100.4, 203.0.113.10",
      },
    });
    expect(clientIp(request)).toBe("203.0.113.10");
  });

  it("accepts curated handles and rejects blanks-that-are-junk, spaces, and overlong names", () => {
    for (const entry of CURATED_FEATURED_ROSTER) {
      for (const handle of [entry.chesscomUsername, entry.lichessUsername]) {
        expect(parsePlatformHandle(handle)).toBe(handle);
      }
    }
    expect(parsePlatformHandle("")).toBe("");
    expect(parsePlatformHandle("  Hikaru  ")).toBe("Hikaru");
    expect(parsePlatformHandle("bad name")).toBeNull();
    expect(parsePlatformHandle("a")).toBeNull();
    expect(parsePlatformHandle("a".repeat(33))).toBeNull();
    expect(parsePlatformHandle("../twins")).toBeNull();
  });

  it("recomputes guardrail fields and rejects rates, ACPL, or sample counts outside calibration bounds", () => {
    const measured = summarizeBlunderCalibration([0, 25, 190, 200, 450], 1800);
    expect(
      sanitizeMeasuredBlunderProfile({
        blunderRate: measured.blunderRate,
        acpl: measured.acpl,
        sampleMoves: measured.sampleMoves,
        targetElo: 1800,
      }),
    ).toEqual(measured);

    const low = sanitizeMeasuredBlunderProfile({
      blunderRate: 0.2,
      acpl: 40,
      sampleMoves: 8,
      targetElo: 800,
    });
    const high = sanitizeMeasuredBlunderProfile({
      blunderRate: 0.2,
      acpl: 40,
      sampleMoves: 8,
      targetElo: 2400,
    });
    expect(low).not.toBeNull();
    expect(high).not.toBeNull();
    expect(low!.wpTolerance).not.toBe(high!.wpTolerance);
    expect(low!.isMeasured).toBe(true);

    expect(
      sanitizeMeasuredBlunderProfile({
        blunderRate: 1.01,
        acpl: 40,
        sampleMoves: 8,
        targetElo: 1500,
      }),
    ).toBeNull();
    expect(
      sanitizeMeasuredBlunderProfile({
        blunderRate: 0.2,
        acpl: 10_001,
        sampleMoves: 8,
        targetElo: 1500,
      }),
    ).toBeNull();
    expect(
      sanitizeMeasuredBlunderProfile({
        blunderRate: 0.2,
        acpl: 40,
        sampleMoves: 81,
        targetElo: 1500,
      }),
    ).toBeNull();
  });

  it("closes client twin writes", async () => {
    const response = await saveTwin();
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("GET");
    const body = (await response.json()) as { saved: boolean };
    expect(body.saved).toBe(false);
  });

  it("rejects an invalid username, an oversized ingestion body, and the request past the per-IP limit", async () => {
    const ip = "203.0.113.20";
    const invalid = await ingest(jsonRequest(ip, { lichessUsername: "bad name" }));
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { errors: string[] };
    expect(invalidBody.errors).toEqual([INVALID_USERNAME_ERROR]);

    const oversized = await ingest(
      jsonRequest("203.0.113.21", { lichessUsername: "a".repeat(3000) }),
    );
    expect(oversized.status).toBe(413);

    const limitedIp = "203.0.113.22";
    for (let i = 0; i < RATE_LIMITS.ingestionIp.limit; i += 1) {
      const allowed = await ingest(jsonRequest(limitedIp, {}));
      expect(allowed.status).toBe(400);
    }
    const blocked = await ingest(jsonRequest(limitedIp, {}));
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
    const blockedBody = (await blocked.json()) as { errors: string[] };
    expect(blockedBody.errors).toEqual([RATE_LIMIT_ERROR]);
  });

  it("rejects a poisoned calibration payload and accepts an in-range one when Supabase is unset", async () => {
    const poisoned = await calibrate(
      jsonRequest("203.0.113.30", {
        lichessUsername: "thibault",
        blunder: {
          isMeasured: true,
          blunderRate: 4,
          acpl: 10,
          sampleMoves: 8,
          wpTolerance: 0,
        },
      }),
    );
    expect(poisoned.status).toBe(400);

    const accepted = await calibrate(
      jsonRequest("203.0.113.31", {
        lichessUsername: "thibault",
        blunder: {
          isMeasured: true,
          blunderRate: 0.2,
          acpl: 40,
          sampleMoves: 8,
          wpTolerance: 0,
          wpPenaltyScale: 99,
          minRetention: 0,
        },
      }),
    );
    expect(accepted.status).toBe(200);
    const body = (await accepted.json()) as {
      updated: boolean;
      configured: boolean;
    };
    expect(body).toEqual({ updated: false, configured: false });
  });

  it("rate-limits twin reads and does not reference a browser publishable key in src", async () => {
    const ip = "203.0.113.40";
    for (let i = 0; i < RATE_LIMITS.twinsReadIp.limit; i += 1) {
      const response = await readTwin(getRequest(ip, "/api/twins"));
      expect(response.status).toBe(400);
    }
    const blocked = await readTwin(getRequest(ip, "/api/twins"));
    expect(blocked.status).toBe(429);

    const needle = ["NEXT_PUBLIC_SUPABASE_", "PUBLISHABLE_KEY"].join("");
    const anon = ["SUPABASE_", "ANON_KEY"].join("");
    const root = path.resolve(process.cwd(), "src");
    const files: string[] = [];
    walk(root, files);
    const hits = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return text.includes(needle) || text.includes(anon);
    });
    expect(hits).toEqual([]);
  });
});

function jsonRequest(ip: string, body: unknown): Request {
  return new Request("http://localhost/api/ingestion", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-real-ip": ip,
    },
    body: JSON.stringify(body),
  });
}

function getRequest(ip: string, pathname: string): Request {
  return new Request(`http://localhost${pathname}`, {
    headers: { "x-real-ip": ip },
  });
}

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx|mts|js|jsx)$/.test(entry)) {
      out.push(full);
    }
  }
}
