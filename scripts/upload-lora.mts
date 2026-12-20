import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { getSupabaseAdmin, isSupabaseConfigured } from "@/lib/cache/supabase";
import {
  LORA_ADAPTERS_BUCKET,
  LORA_MODELS_BUCKET,
  LORA_ONNX_FILENAME,
  loraAdapterStoragePath,
} from "@/lib/persona/lora-adapter";

function loadEnvLocal(): void {
  const envPath = path.resolve(process.cwd(), ".env.local");
  if (!existsSync(envPath)) return;
  for (const rawLine of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

async function ensureBucket(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  id: string,
  isPublic: boolean,
) {
  const { data } = await supabase.storage.listBuckets();
  if (data?.some((bucket) => bucket.id === id)) return;
  const { error } = await supabase.storage.createBucket(id, { public: isPublic });
  if (error) throw new Error(`Could not create bucket ${id}: ${error.message}`);
}

async function main() {
  loadEnvLocal();
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase is not configured.");
  }
  const supabase = getSupabaseAdmin();
  if (!supabase) throw new Error("Supabase admin client unavailable.");

  await ensureBucket(supabase, LORA_ADAPTERS_BUCKET, false);
  await ensureBucket(supabase, LORA_MODELS_BUCKET, true);

  const onnxPath = path.resolve(process.cwd(), "public/models", LORA_ONNX_FILENAME);
  if (!existsSync(onnxPath)) {
    throw new Error(`Missing ${onnxPath}`);
  }
  const onnxBytes = readFileSync(onnxPath);
  const onnxUpload = await supabase.storage
    .from(LORA_MODELS_BUCKET)
    .upload(LORA_ONNX_FILENAME, onnxBytes, {
      contentType: "application/octet-stream",
      upsert: true,
    });
  if (onnxUpload.error) {
    console.warn(
      `ONNX upload skipped (${onnxBytes.byteLength} bytes): ${onnxUpload.error.message}`,
    );
    console.warn(
      "The site will load the LoRA backbone from /models/maia3_23m_lora.onnx or NEXT_PUBLIC_LORA_MODEL_URL.",
    );
  } else {
    console.log(`uploaded ${LORA_ONNX_FILENAME} (${onnxBytes.byteLength} bytes)`);
  }

  const adaptersDir = path.resolve(process.cwd(), ".cache/lora/adapters");
  let uploaded = 0;
  for (const file of readdirSync(adaptersDir)) {
    if (!file.endsWith(".json") || file === "summary.json") continue;
    const meta = JSON.parse(
      readFileSync(path.join(adaptersDir, file), "utf8"),
    ) as {
      twinKey: string;
      displayName?: string;
      usedStock?: boolean;
    };
    const adapterPath = path.join(adaptersDir, file.replace(/\.json$/, ".elora"));
    if (meta.usedStock || !existsSync(adapterPath)) {
      console.log(`skip ${meta.displayName ?? file} (stock fallback)`);
      continue;
    }
    const storagePath = loraAdapterStoragePath(meta.twinKey);
    const upload = await supabase.storage
      .from(LORA_ADAPTERS_BUCKET)
      .upload(storagePath, readFileSync(adapterPath), {
        contentType: "application/octet-stream",
        upsert: true,
      });
    if (upload.error) {
      throw new Error(
        `Adapter upload failed for ${meta.displayName ?? file}: ${upload.error.message}`,
      );
    }
    uploaded += 1;
    console.log(`uploaded ${meta.displayName ?? file} -> ${storagePath}`);
  }
  console.log(`uploaded ${uploaded} adapters`);
}

void main();
