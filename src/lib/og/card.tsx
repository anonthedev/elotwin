import type { ReactNode } from "react";
import { possessiveName } from "./query";
import type { OgPlayerCard } from "./player";

const COLORS = {
  bg: "#111211",
  fg: "#f5efe3",
  muted: "#9b9589",
  soft: "#d7d0c2",
  brass: "#d4a853",
  card: "#181a18",
  border: "#2a2d29",
  cream: "#f5efe3",
  ink: "#141513",
};

function BrandMark() {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 14,
      }}
    >
      <div
        style={{
          width: 52,
          height: 52,
          borderRadius: 14,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: COLORS.cream,
          color: COLORS.ink,
          border: "1px solid rgba(212,168,83,0.7)",
          fontFamily: "Instrument Serif",
          fontSize: 30,
        }}
      >
        <svg width="28" height="28" viewBox="0 0 24 24">
          <path
            fill="#141513"
            d="M12 2.2c.5 0 .9.4.9.9v1.2h1.3c.5 0 .9.4.9.9s-.4.9-.9.9h-1.3v1.3c1.8.4 3.4 1.8 3.8 3.8.3 1.6-.3 3.1-1.4 4.1H16c.6 0 1 .4 1 1v.7H7v-.7c0-.6.4-1 1-1h.7C7.6 14.3 7 12.8 7.3 11.2c.4-2 2-3.4 3.8-3.8V6.1H9.8c-.5 0-.9-.4-.9-.9s.4-.9.9-.9h1.3V3.1c0-.5.4-.9.9-.9zM6.2 18.2h11.6c.6 0 1 .4 1 1v1.1c0 .6-.4 1-1 1H6.2c-.6 0-1-.4-1-1v-1.1c0-.6.4-1 1-1z"
          />
        </svg>
      </div>
      <div
        style={{
          fontFamily: "Instrument Serif",
          fontSize: 34,
          letterSpacing: -1,
        }}
      >
        EloTwin
      </div>
    </div>
  );
}

function Pill({ children }: { children: string }) {
  return (
    <div
      style={{
        display: "flex",
        fontFamily: "JetBrains Mono",
        fontSize: 13,
        fontWeight: 700,
        letterSpacing: 1.6,
        textTransform: "uppercase",
        color: COLORS.brass,
        border: "1px solid rgba(212,168,83,0.4)",
        background: "rgba(212,168,83,0.1)",
        borderRadius: 999,
        padding: "6px 12px",
      }}
    >
      {children}
    </div>
  );
}

function Chip({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        border: `1px solid ${COLORS.border}`,
        background: COLORS.card,
        borderRadius: 12,
        padding: "12px 16px",
        minWidth: 118,
      }}
    >
      <div
        style={{
          fontFamily: "JetBrains Mono",
          fontSize: 11,
          letterSpacing: 1.4,
          textTransform: "uppercase",
          color: COLORS.muted,
        }}
      >
        {label}
      </div>
      <div
        style={{
          marginTop: 4,
          fontSize: 26,
          fontWeight: 700,
          fontFamily: "Plus Jakarta Sans",
        }}
      >
        {value}
      </div>
    </div>
  );
}

function Shell({
  children,
  pill,
}: {
  children: ReactNode;
  pill: string;
}) {
  return (
    <div
      style={{
        width: 1200,
        height: 630,
        display: "flex",
        flexDirection: "column",
        background: COLORS.bg,
        color: COLORS.fg,
        padding: "42px 52px 36px",
        position: "relative",
      }}
    >
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
        }}
      >
        <BrandMark />
        <Pill>{pill}</Pill>
      </div>
      {children}
    </div>
  );
}

export function SiteOgCard() {
  return (
    <Shell pill="Maia-3 · In-Browser">
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          marginTop: 54,
          flex: 1,
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            fontFamily: "Instrument Serif",
            fontSize: 84,
            lineHeight: 0.95,
            letterSpacing: -2,
          }}
        >
          <div>Play anyone&apos;s</div>
          <div style={{ color: COLORS.brass, fontStyle: "italic" }}>
            chess twin.
          </div>
        </div>
        <div
          style={{
            marginTop: 22,
            fontSize: 24,
            color: COLORS.soft,
            maxWidth: 760,
            lineHeight: 1.4,
            fontFamily: "Plus Jakarta Sans",
            fontWeight: 600,
          }}
        >
          Enter a Lichess or Chess.com handle and spar against an AI twin modeled
          on their real openings, rating, and playing habits.
        </div>
        <div style={{ display: "flex", gap: 12, marginTop: 36 }}>
          <Chip label="Platforms" value="Chess.com + Lichess" />
          <Chip label="Engine" value="Maia-3 local" />
          <Chip label="Featured" value="51 twins" />
        </div>
        <div
          style={{
            marginTop: "auto",
            display: "flex",
            justifyContent: "space-between",
            color: COLORS.muted,
            fontSize: 16,
            fontFamily: "Plus Jakarta Sans",
            fontWeight: 600,
          }}
        >
          <div>elotwin.vercel.app</div>
          <div style={{ fontFamily: "JetBrains Mono" }}>
            Personalized chess AI
          </div>
        </div>
      </div>
    </Shell>
  );
}

export function PlayerOgCard({ player }: { player: OgPlayerCard }) {
  const nameSize =
    player.displayName.length <= 14
      ? 60
      : player.displayName.length <= 20
        ? 50
        : player.displayName.length <= 26
          ? 42
          : 36;
  const queryKey = player.platform === "chesscom" ? "chesscom" : "lichess";
  const url = `elotwin.vercel.app/play?${queryKey}=${player.username}`;

  return (
    <Shell pill={player.platformLabel}>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          flex: 1,
        }}
      >
      <div
        style={{
          display: "flex",
          marginTop: 28,
          flex: 1,
          gap: 28,
        }}
      >
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            paddingTop: 8,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              fontFamily: "Instrument Serif",
              fontSize: nameSize,
              lineHeight: 1.02,
              letterSpacing: -1.4,
            }}
          >
            {player.title ? (
              <div
                style={{
                  display: "flex",
                  color: COLORS.ink,
                  background: COLORS.brass,
                  fontFamily: "JetBrains Mono",
                  fontSize: 18,
                  fontWeight: 700,
                  borderRadius: 8,
                  padding: "3px 8px",
                }}
              >
                {player.title}
              </div>
            ) : null}
            <div style={{ display: "flex" }}>
              {`Play ${possessiveName(player.displayName)}`}
            </div>
          </div>
          <div
            style={{
              display: "flex",
              marginTop: 6,
              fontFamily: "Instrument Serif",
              fontSize: nameSize,
              fontStyle: "italic",
              color: COLORS.brass,
              lineHeight: 1.02,
            }}
          >
            AI twin
          </div>
          <div
            style={{
              display: "flex",
              marginTop: 16,
              fontSize: 22,
              color: COLORS.soft,
              maxWidth: 680,
              lineHeight: 1.35,
              fontFamily: "Plus Jakarta Sans",
              fontWeight: 600,
            }}
          >
            {player.tagline}
          </div>
          <div style={{ display: "flex", gap: 10, marginTop: 28 }}>
            {player.rating && player.ratingLabel ? (
              <Chip label={player.ratingLabel} value={String(player.rating)} />
            ) : null}
            <Chip label="Handle" value={player.username} />
          </div>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            width: 280,
            gap: 16,
          }}
        >
          {player.avatarDataUrl ? (
            // ImageResponse uses img, not next/image.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={player.avatarDataUrl}
              width={252}
              height={252}
              alt=""
              style={{
                width: 252,
                height: 252,
                borderRadius: 32,
                objectFit: "cover",
                border: "2px solid rgba(212,168,83,0.55)",
              }}
            />
          ) : (
            <div
              style={{
                width: 252,
                height: 252,
                borderRadius: 32,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: COLORS.cream,
                color: COLORS.ink,
                border: "2px solid rgba(212,168,83,0.55)",
                fontFamily: "Instrument Serif",
                fontSize: 118,
              }}
            >
              {player.initial}
            </div>
          )}
          <div
            style={{
              display: "flex",
              fontFamily: "JetBrains Mono",
              fontSize: 16,
              color: COLORS.soft,
            }}
          >
            @{player.username}
          </div>
        </div>
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          color: COLORS.muted,
          fontSize: 15,
          fontFamily: "Plus Jakarta Sans",
          fontWeight: 600,
        }}
      >
        <div style={{ display: "flex" }}>
          Openings, rating, and style — running in your browser
        </div>
        <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 13 }}>
          {url}
        </div>
      </div>
      </div>
    </Shell>
  );
}
