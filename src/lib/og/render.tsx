import { ImageResponse } from "next/og";
import sharp from "sharp";
import { PlayerOgCard, SiteOgCard } from "./card";
import { loadOgFonts } from "./fonts";
import type { OgPlayerCard } from "./player";

export const OG_SIZE = { width: 1200, height: 630 };
export const OG_JPEG_QUALITY = 82;

async function toJpeg(image: ImageResponse): Promise<Buffer> {
  const png = Buffer.from(await image.arrayBuffer());
  return sharp(png)
    .jpeg({ quality: OG_JPEG_QUALITY, progressive: true })
    .toBuffer();
}

export async function renderOgJpeg(
  player: OgPlayerCard | null,
): Promise<Buffer> {
  const fonts = await loadOgFonts();
  const image = new ImageResponse(
    player ? <PlayerOgCard player={player} /> : <SiteOgCard />,
    {
      ...OG_SIZE,
      fonts,
    },
  );
  return toJpeg(image);
}
