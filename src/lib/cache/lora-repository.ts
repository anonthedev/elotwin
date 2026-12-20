import {
  LORA_ADAPTERS_BUCKET,
  loraAdapterStoragePath,
} from "@/lib/persona/lora-adapter";
import { buildTwinKey } from "./keys";
import { getSupabaseAdmin } from "./supabase";

export async function hasLoraAdapter(
  chesscomUsername: string,
  lichessUsername: string,
): Promise<boolean> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return false;
  const twinKey = buildTwinKey(chesscomUsername, lichessUsername);
  const storagePath = loraAdapterStoragePath(twinKey);
  const { data, error } = await supabase.storage
    .from(LORA_ADAPTERS_BUCKET)
    .list("", { search: storagePath, limit: 20 });
  if (error || !data) return false;
  return data.some((entry) => entry.name === storagePath);
}

export async function downloadLoraAdapter(
  chesscomUsername: string,
  lichessUsername: string,
): Promise<ArrayBuffer | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  const twinKey = buildTwinKey(chesscomUsername, lichessUsername);
  const storagePath = loraAdapterStoragePath(twinKey);
  const { data, error } = await supabase.storage
    .from(LORA_ADAPTERS_BUCKET)
    .download(storagePath);
  if (error || !data) return null;
  return await data.arrayBuffer();
}
