"use strict";

const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { brotliDecompressSync } = require("node:zlib");
const {
  MODEL_ID,
  MODEL_REVISION,
  InferenceSession,
  Tensor,
  Tokenizer,
  chunkText,
  env,
  meanVector,
  normalize,
  packVector,
} = require("./video-encoder-engine");

// The public files of the search model at the fixed revision. Another byte would give vectors that no browser matches.
const MODEL_FILES = {
  "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
  "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  "onnx/model_quantized.onnx": "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4",
};
const MAX_TOKENS = 512;

async function readModelFile([name, sha256]) {
  const response = await fetch(`https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/${name}`);
  if (!response.ok) throw new Error("video_encoder_model_unavailable");
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("video_encoder_model_changed");
  return bytes;
}

async function load(readFile) {
  const [tokenizerFile, settings, model] = await Promise.all(Object.entries(MODEL_FILES).map(readFile));
  const tokenizer = new Tokenizer(JSON.parse(tokenizerFile), JSON.parse(settings));
  env.wasm.numThreads = 1;
  env.wasm.wasmBinary = brotliDecompressSync(readFileSync(join(__dirname, "../assets/ort-wasm-simd-threaded.wasm.br")));
  const session = await InferenceSession.create(model, { executionProviders: ["wasm"] });
  return async (text) => {
    const ids = tokenizer.encode(text).ids.slice(0, MAX_TOKENS);
    const input = (values) => new Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
    const { last_hidden_state: output } = await session.run({
      input_ids: input(ids),
      attention_mask: input(ids.map(() => 1)),
      token_type_ids: input(ids.map(() => 0)),
    });
    const width = output.dims[2];
    const sum = new Float32Array(width);
    output.data.forEach((value, index) => (sum[index % width] += value));
    return normalize(sum);
  };
}

/**
 * The vectors of `texts`, packed as the browser takes them, or null for a text without words. The steps are those of
 * packages/browser-search/runtime.ts. The model loads with the first text and stays for the next video.
 */
function createVideoEncoder({ readFile = readModelFile } = {}) {
  let loading;
  return async (texts) => {
    loading ??= load(readFile).catch((error) => {
      loading = undefined;
      throw error;
    });
    const encode = await loading;
    const vectors = [];
    for (const text of texts) {
      const parts = [];
      for (const part of chunkText(text)) parts.push(await encode(part));
      vectors.push(parts.length ? packVector(meanVector(parts)) : null);
    }
    return { model: MODEL_REVISION, vectors };
  };
}

module.exports = { MODEL_FILES, MODEL_REVISION, createVideoEncoder };
