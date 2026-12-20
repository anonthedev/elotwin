export const LORA_ADAPTER_MAGIC = "ELOTLORA";
export const LORA_ADAPTER_VERSION = 1;
export const LORA_BACKBONE = "23m" as const;
export const LORA_RANK = 8;
export const LORA_ALPHA = 16;
export const LORA_ADAPTERS_BUCKET = "lora-adapters";
export const LORA_MODELS_BUCKET = "maia-models";
export const LORA_ONNX_FILENAME = "maia3_23m_lora.onnx";

export interface LoraTensorSpec {
  name: string;
  shape: number[];
  dtype: "float16" | "float32";
  offset: number;
  nbytes: number;
}

export interface LoraAdapterHeader {
  version: number;
  variant: string;
  rank: number;
  alpha: number;
  tensors: LoraTensorSpec[];
}

export interface ParsedLoraAdapter {
  header: LoraAdapterHeader;
  tensors: Record<string, { shape: number[]; data: Float32Array }>;
}

export function loraAdapterStoragePath(twinKey: string): string {
  const safe = twinKey
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${safe || "twin"}.elora`;
}

function decodeFloat16(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) {
    return sign * 2 ** -14 * (fraction / 1024);
  }
  if (exponent === 31) {
    return fraction ? Number.NaN : sign * Number.POSITIVE_INFINITY;
  }
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

function float16BytesToFloat32(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength % 2 !== 0) {
    throw new Error("LoRA adapter tensor is not aligned to float16.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(bytes.byteLength / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = decodeFloat16(view.getUint16(i * 2, true));
  }
  return out;
}

function float32BytesToFloat32(bytes: Uint8Array): Float32Array {
  if (bytes.byteLength % 4 !== 0) {
    throw new Error("LoRA adapter tensor is not aligned to float32.");
  }
  const copy = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  );
  return new Float32Array(copy);
}

export function parseLoraAdapter(buffer: ArrayBuffer): ParsedLoraAdapter {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 12) {
    throw new Error("LoRA adapter is truncated.");
  }
  const magic = new TextDecoder().decode(bytes.subarray(0, 8));
  if (magic !== LORA_ADAPTER_MAGIC) {
    throw new Error("LoRA adapter magic header is invalid.");
  }
  const headerLen = new DataView(buffer).getUint32(8, true);
  const headerStart = 12;
  const headerEnd = headerStart + headerLen;
  if (headerEnd > bytes.byteLength) {
    throw new Error("LoRA adapter header is truncated.");
  }
  const header = JSON.parse(
    new TextDecoder().decode(bytes.subarray(headerStart, headerEnd)),
  ) as LoraAdapterHeader;
  if (header.version !== LORA_ADAPTER_VERSION) {
    throw new Error(`Unsupported LoRA adapter version ${header.version}.`);
  }
  if (header.variant !== LORA_BACKBONE) {
    throw new Error(`LoRA adapter variant ${header.variant} is not supported.`);
  }

  const payload = bytes.subarray(headerEnd);
  const tensors: ParsedLoraAdapter["tensors"] = {};
  for (const spec of header.tensors) {
    const slice = payload.subarray(spec.offset, spec.offset + spec.nbytes);
    if (slice.byteLength !== spec.nbytes) {
      throw new Error(`LoRA tensor ${spec.name} is truncated.`);
    }
    const data =
      spec.dtype === "float16"
        ? float16BytesToFloat32(slice)
        : float32BytesToFloat32(slice);
    const expected = spec.shape.reduce((n, dim) => n * dim, 1);
    if (data.length !== expected) {
      throw new Error(`LoRA tensor ${spec.name} has the wrong length.`);
    }
    tensors[spec.name] = { shape: spec.shape, data };
  }
  return { header, tensors };
}
