import { describe, expect, it } from "vitest";
import {
  LORA_ADAPTER_MAGIC,
  LORA_ADAPTER_VERSION,
  loraAdapterStoragePath,
  parseLoraAdapter,
} from "../lora-adapter";

function packFixture(): ArrayBuffer {
  const tensor = new Float32Array([1, 2, 3, 4]);
  const fp16 = new Uint16Array(tensor.length);
  // Encode 1,2,3,4 as float16 exactly.
  fp16[0] = 0x3c00;
  fp16[1] = 0x4000;
  fp16[2] = 0x4200;
  fp16[3] = 0x4400;
  const payload = new Uint8Array(fp16.buffer);
  const header = {
    version: LORA_ADAPTER_VERSION,
    variant: "23m",
    rank: 8,
    alpha: 16,
    tensors: [
      {
        name: "token_projection.lora_A",
        shape: [2, 2],
        dtype: "float16",
        offset: 0,
        nbytes: payload.byteLength,
      },
    ],
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(12 + headerBytes.byteLength + payload.byteLength);
  out.set(new TextEncoder().encode(LORA_ADAPTER_MAGIC), 0);
  new DataView(out.buffer).setUint32(8, headerBytes.byteLength, true);
  out.set(headerBytes, 12);
  out.set(payload, 12 + headerBytes.byteLength);
  return out.buffer;
}

describe("LoRA adapter codec", () => {
  it("builds a stable storage path from a twin key", () => {
    expect(loraAdapterStoragePath("c:hikaru|l:")).toBe("c_hikaru_l.elora");
  });

  it("parses a packed float16 adapter into float32 tensors", () => {
    const parsed = parseLoraAdapter(packFixture());
    expect(parsed.header.variant).toBe("23m");
    expect(Array.from(parsed.tensors["token_projection.lora_A"].data)).toEqual([
      1, 2, 3, 4,
    ]);
  });
});
