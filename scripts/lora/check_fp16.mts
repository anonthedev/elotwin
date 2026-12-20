import { STARTPOS_FEN, buildHistoryTokens, resolveHistory } from "maia3-js";
import { readFileSync } from "node:fs";
import * as ort from "onnxruntime-node";
import { parseLoraAdapter } from "../../src/lib/persona/lora-adapter";

async function run(modelPath: string, tokens: Float32Array, adapter: ReturnType<typeof parseLoraAdapter>) {
  const sess = await ort.InferenceSession.create(modelPath);
  const feeds: Record<string, ort.Tensor> = {
    tokens: new ort.Tensor("float32", tokens, [1, 64, 96]),
    self_elo: new ort.Tensor("int64", BigInt64Array.from([BigInt(2600)]), [1]),
    oppo_elo: new ort.Tensor("int64", BigInt64Array.from([BigInt(2600)]), [1]),
  };
  for (const [name, tensor] of Object.entries(adapter.tensors)) {
    feeds[name] = new ort.Tensor("float32", tensor.data, tensor.shape);
  }
  const out = await sess.run(feeds);
  return out.logits_move.data as Float32Array;
}

async function main() {
  const boards = resolveHistory({ fen: STARTPOS_FEN });
  const tokens = buildHistoryTokens(boards);
  const adapterBuf = readFileSync(".cache/lora/adapters/c_hikaru_l_.elora");
  const adapter = parseLoraAdapter(
    adapterBuf.buffer.slice(
      adapterBuf.byteOffset,
      adapterBuf.byteOffset + adapterBuf.byteLength,
    ),
  );
  const fp32 = await run("public/models/maia3_23m_lora.onnx", tokens, adapter);
  const fp16 = await run("public/models/maia3_23m_lora.fp16.onnx", tokens, adapter);
  let max = 0;
  let argA = 0;
  let argB = 0;
  for (let i = 0; i < fp32.length; i += 1) {
    max = Math.max(max, Math.abs(fp32[i] - fp16[i]));
    if (fp32[i] > fp32[argA]) argA = i;
    if (fp16[i] > fp16[argB]) argB = i;
  }
  console.log({ max, argA, argB });
}

void main();
