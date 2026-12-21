import { describe, expect, it, vi } from "vitest";
import { twinOgMetadata } from "../metadata";
import { resolveOgPlayer } from "../player";
import { buildOgImagePath, parseOgQuery, possessiveName } from "../query";

describe("OG query helpers", () => {
  it("builds a player image path from chesscom and lichess handles", () => {
    expect(
      buildOgImagePath({
        chesscomUsername: "SamayRaina",
        lichessUsername: "",
      }),
    ).toBe("/og?chesscom=SamayRaina");
    expect(
      buildOgImagePath({
        chesscomUsername: "",
        lichessUsername: "DrNykterstein",
      }),
    ).toBe("/og?lichess=DrNykterstein");
    expect(
      buildOgImagePath({ chesscomUsername: "", lichessUsername: "" }),
    ).toBe("/og");
  });

  it("rejects invalid handles", () => {
    expect(
      parseOgQuery({
        get: (name) => (name === "chesscom" ? "bad name!" : null),
      }),
    ).toBeNull();
  });

  it("writes the approved possessive headline fragment", () => {
    expect(possessiveName("Samay Raina")).toBe("Samay Raina's");
  });
});

describe("resolveOgPlayer", () => {
  it("uses Chess.com profile, most-played rating, and featured tagline", async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/player/SamayRaina")) {
        return Response.json({
          name: "Samay Raina",
          title: "M",
          avatar: "https://images.chesscomfiles.com/uploads/v1/user/samay.jpeg",
        });
      }
      if (url.endsWith("/player/SamayRaina/stats")) {
        return Response.json({
          chess_rapid: {
            last: { rating: 1931 },
            record: { win: 5000, loss: 5000, draw: 172 },
          },
          chess_blitz: {
            last: { rating: 1472 },
            record: { win: 10, loss: 10, draw: 0 },
          },
        });
      }
      if (url.includes("images.chesscomfiles.com")) {
        return new Response(Buffer.from("avatar-bytes"), {
          headers: { "content-type": "image/jpeg" },
        });
      }
      return new Response("missing", { status: 404 });
    }) as unknown as typeof fetch;

    const player = await resolveOgPlayer(
      { chesscomUsername: "SamayRaina", lichessUsername: "" },
      { fetchImpl },
    );

    expect(player).toMatchObject({
      displayName: "Samay Raina",
      title: "M",
      rating: 1931,
      ratingLabel: "Rapid",
      tagline: "Entertaining club-level blitz & tactical swings",
      platformLabel: "Chess.com",
    });
    expect(player?.avatarDataUrl).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("falls back to featured Elo when Lichess ratings are too sparse", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({
        username: "DrNykterstein",
        title: "GM",
        perfs: {
          bullet: { rating: 3263, games: 4, rd: 80 },
        },
      }),
    ) as unknown as typeof fetch;

    const player = await resolveOgPlayer(
      { chesscomUsername: "", lichessUsername: "DrNykterstein" },
      { fetchImpl },
    );

    expect(player).toMatchObject({
      displayName: "DrNykterstein",
      title: "GM",
      rating: 2600,
      ratingLabel: "Twin Elo",
      avatarDataUrl: null,
    });
  });
});

describe("twinOgMetadata", () => {
  it("points play URLs at a username-specific JPEG OG image", async () => {
    const metadata = twinOgMetadata({
      chesscom: "SamayRaina",
      path: "/play",
    });

    expect(metadata.openGraph?.images).toEqual([
      expect.objectContaining({
        url: "/og?chesscom=SamayRaina",
        type: "image/jpeg",
        width: 1200,
        height: 630,
      }),
    ]);
    expect(metadata.title).toBe("Play Samay Raina's AI twin — EloTwin");
  });
});
