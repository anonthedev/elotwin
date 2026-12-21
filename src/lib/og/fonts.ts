import { readFile } from "node:fs/promises";

export interface OgFont {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 500 | 600 | 700;
  style: "normal" | "italic";
}

let fontsPromise: Promise<OgFont[]> | null = null;

async function readFont(fileUrl: URL): Promise<ArrayBuffer> {
  const buffer = await readFile(fileUrl);
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  );
}

export function loadOgFonts(): Promise<OgFont[]> {
  if (!fontsPromise) {
    fontsPromise = Promise.all([
      readFont(new URL("./fonts/InstrumentSerif-Regular.ttf", import.meta.url)),
      readFont(new URL("./fonts/InstrumentSerif-Italic.ttf", import.meta.url)),
      readFont(new URL("./fonts/PlusJakartaSans-SemiBold.ttf", import.meta.url)),
      readFont(new URL("./fonts/PlusJakartaSans-Bold.ttf", import.meta.url)),
      readFont(new URL("./fonts/JetBrainsMono-Medium.ttf", import.meta.url)),
      readFont(new URL("./fonts/JetBrainsMono-Bold.ttf", import.meta.url)),
    ]).then(
      ([serif, serifItalic, sansSemi, sansBold, monoMedium, monoBold]) => [
        {
          name: "Instrument Serif",
          data: serif,
          weight: 400,
          style: "normal",
        },
        {
          name: "Instrument Serif",
          data: serifItalic,
          weight: 400,
          style: "italic",
        },
        {
          name: "Plus Jakarta Sans",
          data: sansSemi,
          weight: 600,
          style: "normal",
        },
        {
          name: "Plus Jakarta Sans",
          data: sansBold,
          weight: 700,
          style: "normal",
        },
        {
          name: "JetBrains Mono",
          data: monoMedium,
          weight: 500,
          style: "normal",
        },
        {
          name: "JetBrains Mono",
          data: monoBold,
          weight: 700,
          style: "normal",
        },
      ],
    );
  }
  return fontsPromise;
}
